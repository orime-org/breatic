// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Erase, expand and segment retake (inner#2262) execution admission (inner#1306 execution design §10.4, §10.5, §10.6, §10.8 server keys; inner#2048
 * §12.4 积分与运行闸门 and 账号自己的 key rows, which replace the per-step quote and retry quote of §10.4 and §10.5:
 * frames-split §7.19 has no retry).
 *
 * Real admission, authorization, PG, Redis, holds and queue; only the external presentation snapshot (ingest) and the
 * stored ledger objects (fetch) are controlled. The presented source has 1011 frames of 1/200 s (5.055 s, 960x540), so an
 * erase range is resampled on the 30 fps grid. The deployment's provider is built per case, with or without its own
 * WaveSpeed key; the payer's key is saved and its model pointed at WaveSpeed as the settings route does.
 *
 * The quote is `{credits, ownKey}`: `credits` is only what we pay for, `ownKey` says the model steps are paid by the payer's
 * key. Admission holds exactly the quote, and a payer-key run holds the container work alone, never nothing (a planned run
 * has a minimum). Each refusal is a 400 whose message is its `server.mini_tool.*` key, with no durable effect; with no key
 * for WaveSpeed on either side, quote and admission answer 503.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Hono } from "hono";
import type { Queue } from "bullmq";
import { z } from "zod";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import * as shared from "@breatic/shared";
import * as miniTools from "@breatic/shared/mini-tools";
import { fingerprintMiniToolAnalysisInput, miniToolAnalysisRecordSchema, projectMiniToolAnalysisInput } from "@breatic/shared/mini-tools";
import { createProvider } from "@breatic/provider";
import { MIN_TASK_CREDIT_COST, estimateModelCredits, estimateTaskCredits, initProvider, miniToolFrozenAnalysisSchema, readProviderConfig } from "@breatic/domain";
import { seedDesignatedLot, seedStudioFixture, type StudioFixture } from "./studio-credit-fixtures.js";
import { presentedSource, REMOVAL_PLAN, type PresentedOptions, type PresentedSource } from "./presentation-fixtures.js";

type Range = { start: number; end: number };
type Frame = { x: number; y: number; width: number; height: number };
interface Fixture extends StudioFixture { body: Record<string, unknown> & { run_id: string; draft: { draftId: string; source: { nodeId: string; canonicalURL: string }; params: Record<string, unknown> }; analysis_refs: unknown[]; outputs: { nodeId: string }[] }; analysisRunId?: string }
interface Plan extends Record<string, unknown> { tool: string; credits: number }
interface Quote { credits: number; ownKey: boolean }

const outside = vi.hoisted(() => ({ snapshots: new Map<string, unknown>(), bodies: new Map<string, string>(), ingest: vi.fn(), config: vi.fn() }));
vi.mock("@breatic/core", async (original) => ({ ...await original<typeof core>(), getMiniToolsConfig: outside.config }));
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof shared>(), videoPresentationAtIngest: outside.ingest }));

// The shared planners admission must use (§10.4, §10.5); read by name so this file compiles before they exist.
const planners = miniTools as unknown as {
  modelGrid: (frameCount: number, fps: { numerator: number; denominator: number }, maxFps: number) => { mode: string; rate: number; frameCount: number };
  videoExpandLayout: (frame: Frame, source: { width: number; height: number }, maxSide: number) => Record<string, unknown>;
};
const BRIA = "bria-video-eraser-mask";
const VACE = "wan-2.1-14b-vace";
const SAM3 = "sam3-video-rle";
const SEEDANCE = "seedance-2.5-image-to-video";
const TRACKED_PROFILE = { id: "sam3-video-rle", version: "wavespeed-ai/sam3-video-rle", weightsHash: null, params: { apply_mask: false, default_prompt: "object" } };
const V = 5.055;
const ACCEPTED_AT = "2026-11-07T08:00:00.123456Z";
const SECRET = randomBytes(32);
const RING = { current: "t1", keys: { t1: SECRET } };
const PAYER_KEY = "ws-payer-key-never-stored";

let pg: ReturnType<typeof core.createPgClient>;
let queue: Queue;
let app: Hono;
let base: core.MiniToolsConfig;
let settings: core.MiniToolsConfig;
let publicUrl: (key: string) => string;
const tokens: string[] = [];

/**
 * Configure a real paid admission with BYOK on.
 * @param multiplier - The deployment's credit multiplier.
 * @throws {Error} On invalid deployment configuration.
 */
function configure(multiplier = "1"): void {
  core.initCore({ ...process.env, PAYMENT_ENABLED: "true", CREDIT_MULTIPLIER: multiplier, STRIPE_SECRET_KEY: "sk_test_unused_erase",
    STRIPE_WEBHOOK_SECRET: "whsec_unused_erase", UPLOAD_BASE_URL: "https://assets.example.test",
    BYOK_ENABLED: "true", PROVIDER_KEY_SECRET_ID: "t1", PROVIDER_KEY_SECRETS: JSON.stringify({ t1: SECRET.toString("hex") }) });
}

/**
 * Build this process's provider on the shipped configuration, the deployment holding its own WaveSpeed key or not.
 * @param wavespeed - Whether the deployment has a WaveSpeed key.
 */
function deploy(wavespeed: boolean): void {
  initProvider(createProvider({ config: readProviderConfig(), keyOf: (name: string) => (wavespeed && name === "WAVESPEED_API_KEY" ? "deployment-suite-key" : undefined),
    llmMaxRetries: 0, cleanText: (text: string) => text }));
}

/**
 * The §10.6 execution blocks; matte values are the composite tests'.
 * @returns The blocks.
 */
function executions(): Record<string, unknown> {
  return {
    "video.erase": { container_class: "MiniToolContainerStd4", precheck_seconds: 300, max_outputs: 1,
      model: { name: BRIA, max_grid_fps: 30, async_rejection: { path: "code", equals: 1401 } }, matte: { dilate: 4, feather: 4 } },
    "video.expand": { container_class: "MiniToolContainerStd4", precheck_seconds: 300, max_outputs: 1,
      model: { name: VACE, max_window_seconds: 10, overlap_seconds: 0.625, model_fps: 16 }, max_duration_seconds: 180, max_target_side: 4096 },
    "video.retake": { container_class: "MiniToolContainerStd4", precheck_seconds: 300, max_outputs: 1,
      model: { name: SEEDANCE, min_aspect: 0.4, max_aspect: 2.5 } },
  };
}

beforeAll(async () => {
  configure(); deploy(true); core.loadLocales(); core.initLogger("erase-expand-admission-test");
  const actual = await vi.importActual<typeof core>("@breatic/core");
  base = structuredClone(actual.getMiniToolsConfig());
  pg = core.createPgClient(inject("DATABASE_URL"), { name: "erase-expand-admission-fixtures", max: 8 });
  const storage = await core.getStorageAdapter();
  publicUrl = storage.publicUrl.bind(storage);
  queue = core.createQueue("tasks");
  app = (await import("@server/app.js")).createApp();
});
beforeEach(() => {
  configure(); deploy(true);
  settings = structuredClone(base);
  for (const [tool, block] of Object.entries(executions())) Reflect.set(settings.executions, tool, block);
  outside.config.mockImplementation(() => settings);
  outside.snapshots.clear(); outside.bodies.clear();
  outside.ingest.mockReset().mockImplementation(async (_url: string, _secret: string, input: { action: string; storageKey: string }): Promise<unknown> => {
    if (input.action !== "read") throw new Error(`Unexpected presentation admission ${input.action}`);
    const snapshot = outside.snapshots.get(input.storageKey);
    if (!snapshot) throw new Error("Unseeded external presentation snapshot");
    return structuredClone(snapshot);
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const body = outside.bodies.get(url);
    if (body === undefined) throw new Error(`Admission must not fetch an unregistered URL: ${url}`);
    return new Response(body, { headers: { "Content-Type": "application/json" } });
  }));
});
afterAll(async () => {
  for (const token of tokens) await core.revokeSession(core.getRedis(), token);
  await pg.end(); core.initCore(process.env); initProvider(); vi.unstubAllGlobals();
});

/**
 * Register the source and its selected tool input and fund the Studio.
 * @param options - Whether the source is transparent and the Studio's credits.
 * @param options.transparent - A source whose presentation fills with transparency.
 * @param options.credits - The Studio's credits; 1000 when absent.
 * @param options.presented - The selected version's plan and frame counts; the 1011 frames at 960x540 when absent.
 * @returns The fixture parts every request needs.
 * @throws {Error} On fixture SQL failure.
 */
async function seedSource(options: { transparent?: boolean; credits?: number; presented?: PresentedOptions } = {}): Promise<StudioFixture & { sourceKey: string; presented: PresentedSource; binding: z.infer<typeof miniToolAnalysisRecordSchema>["binding"] }> {
  const target = await seedStudioFixture(pg, "erase");
  await pg`INSERT INTO project_members (project_id,user_id,role) VALUES (${target.projectId},${target.userId},'editor')`;
  if ((options.credits ?? 1000) > 0) await seedDesignatedLot(pg, target, options.credits ?? 1000);
  const sourceId = randomUUID(); const sourceKey = `video/erase/${sourceId}.mp4`; const hash = randomBytes(32).toString("hex");
  await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,width,height,duration_seconds)
    VALUES (${sourceId},${target.studioId},${hash},${sourceKey},${publicUrl(sourceKey)},4096,'video/mp4','video','upload',${target.userId},960,540,${V})`;
  const presented = await presentedSource(hash, sourceKey, publicUrl, { ...options.presented, transparent: options.transparent });
  outside.snapshots.set(sourceKey, presented.snapshot);
  const binding = { assetId: sourceId, contentHash: hash, canonicalURL: publicUrl(sourceKey), kind: "video" as const, mediaInfo: { width: 960, height: 540, duration: V, mimeType: "video/mp4" } };
  return { ...target, sourceKey, presented, binding };
}

/**
 * The common request around a draft.
 * @param target - The seeded source.
 * @param tool - The tool.
 * @param params - The draft parameters.
 * @param recipe - The output recipe.
 * @returns The body.
 */
function request(target: Awaited<ReturnType<typeof seedSource>>, tool: string, params: Record<string, unknown>, recipe: string): Fixture["body"] {
  return { tool, project_id: target.projectId, space_id: randomUUID(), run_id: randomUUID(),
    draft: { version: 1, draftId: randomUUID(), revision: randomUUID(),
      source: { nodeId: randomUUID(), canonicalURL: target.binding.canonicalURL, mediaInfo: target.binding.mediaInfo }, inputs: [], params },
    analysis_refs: [], presentation_ref: target.presented.presentationRef, outputs: [{ outputIndex: 0, nodeId: randomUUID(), recipe: { kind: recipe } }] } as unknown as Fixture["body"];
}

/**
 * Seed an erase request over a range with its tracked mask analysis.
 * @param range - The erase range in seconds.
 * @param options - The anchor, the analysis status, transparency and credits.
 * @param options.anchorFrame - The anchor's presentation frame.
 * @param options.status - The tracking analysis status.
 * @param options.transparent - A transparent source.
 * @param options.credits - The Studio's credits.
 * @returns The fixture.
 * @throws {Error} On fixture SQL failure or an invalid analysis fixture.
 */
async function seedErase(range: Range, options: { anchorFrame?: number; status?: "completed" | "running"; transparent?: boolean; credits?: number } = {}): Promise<Fixture> {
  const target = await seedSource(options);
  const anchorFrame = options.anchorFrame ?? Math.round(range.start * 200);
  // The range is grid frames of the 200 fps fixture (frames-split §10.12).
  const params = { range: { start: Math.round(range.start * 200), end: Math.round(range.end * 200) }, anchor: { frameIndex: anchorFrame }, region: { box: { x: 0.3, y: 0.3, width: 0.2, height: 0.2 }, points: [] }, trackingPrompt: "" };
  const body = request(target, "video.erase", params, "erase");
  const analysisRunId = randomUUID(); const revision = randomUUID(); const rleId = randomUUID(); const rleKey = `document/erase/${rleId}.json`;
  await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id)
    VALUES (${rleId},${target.studioId},${randomBytes(32).toString("hex")},${rleKey},${publicUrl(rleKey)},2048,'text/plain','document','generated',${target.userId})`;
  const analysisInput = projectMiniToolAnalysisInput({ kind: "tracked_mask", source: body.draft.source, params, profile: TRACKED_PROFILE });
  const inputFingerprint = await fingerprintMiniToolAnalysisInput(analysisInput);
  const frames = Math.round((range.end - range.start) * 200);
  const identity = { schemaVersion: 1 as const, draftId: body.draft.draftId, revision, kind: "tracked_mask" as const, analysisRunId, acceptedAt: ACCEPTED_AT, binding: target.binding, analysisInput, inputFingerprint };
  const result = { ...identity, width: 960, height: 540, frameCount: frames, fps: { numerator: 200, denominator: 1 }, anchor: params.anchor, regionFingerprint: "c".repeat(64),
    artifactRefs: [{ role: "rle", assetId: rleId, canonicalURL: publicUrl(rleKey), contentHash: "d".repeat(64), kind: "document", mimeType: "text/plain", size: 2048, frameMetadata: null }] };
  const status = options.status ?? "completed";
  const record = miniToolAnalysisRecordSchema.parse({ ...identity, status, result: status === "completed" ? result : null, error: null, usage: [], artifactUnavailable: false });
  const analysis = miniToolFrozenAnalysisSchema.parse({ schemaVersion: 1, analysisRunId, projectId: target.projectId, spaceId: body.space_id as string, hostNodeId: body.draft.source.nodeId,
    draftId: body.draft.draftId, revision, kind: "tracked_mask", source: body.draft.source, binding: target.binding, analysisInput, inputFingerprint,
    presentationRef: target.presented.presentationRef, presentations: { source: target.presented.bundle }, versionIds: { source: target.presented.versionId }, chargeTo: "user" });
  const taskParams = { analysis, requestFingerprint: randomBytes(32).toString("hex"), sourceKey: target.sourceKey, credits: 0 };
  await pg`INSERT INTO tasks (id,user_id,project_id,space_id,task_type,mode,source,status,params,result,created_at)
    VALUES (${analysisRunId},${target.userId},${target.projectId},${body.space_id as string},'mini_tool_analysis','append','mini_tool',${status},
      ${pg.json(z.json().parse(taskParams))},${pg.json(z.json().parse({ analysis: record }))},${ACCEPTED_AT}::text::timestamptz)`;
  body.analysis_refs = [{ version: 1, draftId: body.draft.draftId, analysisRunId, inputFingerprint, toolId: "video.erase", kind: "tracked_mask" }];
  return { ...target, body, analysisRunId };
}

/**
 * Seed an expand request.
 * @param frame - The expansion frame.
 * @param options - Transparency, the draft's prompt and credits.
 * @param options.transparent - A transparent source.
 * @param options.prompt - The draft prompt.
 * @param options.credits - The Studio's credits.
 * @returns The fixture.
 * @throws {Error} On fixture SQL failure.
 */
async function seedExpand(frame: Frame, options: { transparent?: boolean; prompt?: string; credits?: number } = {}): Promise<Fixture> {
  const target = await seedSource(options);
  return { ...target, body: request(target, "video.expand", { frame, ratio: "free", prompt: options.prompt ?? "" }, "expand") };
}

/**
 * Seed a segment retake request (inner#2262).
 * @param range - The span in grid frames.
 * @param options - Transparency, the draft's prompt, the selected version and credits.
 * @param options.transparent - A transparent source.
 * @param options.prompt - The draft prompt.
 * @param options.presented - The selected version's plan and frame counts.
 * @param options.credits - The Studio's credits.
 * @returns The fixture.
 * @throws {Error} On fixture SQL failure.
 */
async function seedRetake(range: Range, options: { transparent?: boolean; prompt?: string; presented?: PresentedOptions; credits?: number } = {}): Promise<Fixture> {
  const target = await seedSource(options);
  return { ...target, body: request(target, "video.retake", { range, prompt: options.prompt ?? "He waves." }, "retake") };
}

/**
 * A selected version at 24 fps.
 * @param width - Its width.
 * @param height - Its height.
 * @param frameCount - Its frames.
 * @returns The options of `presentedSource`.
 */
function at24(width: number, height: number, frameCount: number): PresentedOptions {
  return { plan: { ...REMOVAL_PLAN, grid: { ...REMOVAL_PLAN.grid, fps: { numerator: 24, denominator: 1 } }, display: { width, height } },
    display: { frameCount, realFrameCount: frameCount }, duration: frameCount / 24 };
}

/**
 * A session cookie for the fixture's user.
 * @param f - The fixture.
 * @returns The cookie header.
 */
async function cookie(f: Fixture): Promise<string> {
  const token = randomBytes(24).toString("hex"); tokens.push(token); await core.setSession(core.getRedis(), token, f.userId);
  return `${core.sessionCookieName()}=${token}`;
}

/**
 * Drive the real HTTP auth, idempotency, validation and planned startup.
 * @param f - The fixture.
 * @param body - The body.
 * @returns The response.
 */
async function post(f: Fixture, body: unknown = f.body): Promise<Response> {
  return app.request("/api/v1/mini-tools", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), Cookie: await cookie(f) }, body: JSON.stringify(body) });
}

/**
 * Quote the request through the real app.
 * @param f - The fixture.
 * @returns The response.
 */
async function quote(f: Fixture): Promise<Response> {
  return app.request("/api/v1/mini-tools/quote", { method: "POST", headers: { "Content-Type": "application/json", Cookie: await cookie(f) }, body: JSON.stringify(f.body) });
}

/**
 * Require a quote and return it.
 * @param f - The fixture.
 * @returns The quote.
 */
async function quoted(f: Fixture): Promise<Quote> {
  const response = await quote(f);
  expect(response.status, await response.clone().text()).toBe(200);
  return ((await response.json()) as { data: Quote }).data;
}

/**
 * Require a real admission and return the frozen plan.
 * @param f - The fixture.
 * @returns The plan.
 */
async function accept(f: Fixture): Promise<Plan> {
  const response = await post(f);
  expect({ status: response.status, body: await response.json() }).toEqual({ status: 201, body: { data: { task_id: f.body.run_id, status: "pending" } } });
  const [row] = await pg<{ params: { miniToolExecution: Plan } }[]>`SELECT params FROM tasks WHERE id=${f.body.run_id}`;
  if (!row) throw new Error("Missing accepted task");
  return row.params.miniToolExecution;
}

/**
 * Count only this run's original owners.
 * @param id - The run.
 * @returns The counts.
 */
async function effects(id: string): Promise<{ tasks: number; rows: number; holds: number; jobs: number }> {
  const [count] = await pg<{ tasks: number; rows: number; holds: number }[]>`SELECT
    (SELECT count(*)::int FROM tasks WHERE id=${id}) AS tasks,
    (SELECT count(*)::int FROM node_tasks WHERE task_id=${id}) AS rows,
    (SELECT count(*)::int FROM credit_holds WHERE reference_id=${id}) AS holds`;
  if (!count) throw new Error("Missing count projection");
  return { ...count, jobs: await queue.getJob(id) ? 1 : 0 };
}

/**
 * The amounts held for a run.
 * @param id - The run.
 * @returns The amounts.
 */
async function held(id: string): Promise<number[]> {
  return (await pg<{ amount: number }[]>`SELECT amount::float8 AS amount FROM credit_holds WHERE reference_id=${id}`).map((row) => row.amount);
}

/**
 * The key row a run was accepted on.
 * @param id - The run.
 * @returns Its `key_id`.
 */
async function keyIdOf(id: string): Promise<string | null> {
  const [row] = await pg<{ key_id: string | null }[]>`SELECT key_id FROM tasks WHERE id=${id}`;
  return row!.key_id;
}

/**
 * Give the payer a WaveSpeed key and point the models at WaveSpeed.
 * @param f - The fixture.
 * @param models - The models.
 * @returns The key row's id.
 */
async function payerKey(f: Fixture, models: readonly string[]): Promise<string> {
  const saved = await core.accountProviderKeysRepo.saveKey({ userId: f.userId, upstream: "wavespeed", ciphertext: core.sealProviderKey(PAYER_KEY, RING), displayHint: "ws-…ored" });
  for (const model of models) await core.accountModelUpstreamsRepo.setModelUpstream(f.userId, model, "wavespeed");
  return saved.id;
}

/**
 * Require a 400 refusal that tells the user why and no durable effect.
 * @param f - The fixture.
 * @param key - The user-facing message key.
 * @param params - Its ICU values.
 * @returns Nothing.
 */
async function refused(f: Fixture, key: string, params?: Record<string, number>): Promise<void> {
  const response = await post(f);
  const json = await response.json() as { error?: { message?: string; reason?: string } };
  expect({ status: response.status, reason: json.error?.reason, message: json.error?.message }).toEqual({ status: 400, reason: undefined, message: shared.t(key, params) });
  expect(await effects(f.body.run_id)).toEqual({ tasks: 0, rows: 0, holds: 0, jobs: 0 });
}

/** Bria's price for a 3 s model input (§10.1: 0.05 dollars a second, rounded up, capped at 5 s). */
const briaCredits = async (): Promise<number> => shared.ceilToCreditCent(await estimateTaskCredits(BRIA, { params: {}, durations: { video: [3] }, sources: ["video"] }));
/** VACE's price for one 10 s window in the 832x480 frame. */
const vaceCredits = async (): Promise<number> => shared.ceilToCreditCent(await estimateTaskCredits(VACE, { params: { duration: 10 }, durations: { video: [10] }, sources: ["video"] }));

/** Seedance's price for a 4 s clip at 720p. */
const seedanceCredits = async (): Promise<number> => shared.ceilToCreditCent(await estimateTaskCredits(SEEDANCE, { params: { duration: 4, resolution: "720p", generate_audio: false }, durations: {}, sources: ["image"] }));

describe("erase fresh admission (execution design §10.4)", () => {
  it("EA01 admits a 3 s range over one completed tracked mask, freezing the eraser on WaveSpeed and holding more than Bria's price", async () => {
    const f = await seedErase({ start: 1, end: 4 });
    const plan = await accept(f);
    expect(planners.modelGrid(600, { numerator: 200, denominator: 1 }, 30)).toEqual({ mode: "resample", rate: 30, frameCount: 90 });
    expect(plan).toMatchObject({ tool: "video.erase", model: BRIA, route: { mode: "upstream", upstream: "wavespeed" } });
    expect(plan).not.toHaveProperty("stepCredits");
    expect(plan).not.toHaveProperty("stepKeys");
    expect(plan.credits).toBeGreaterThan(await briaCredits());
    expect(await held(f.body.run_id)).toEqual([plan.credits]);
  });

  it("EA02 admits a range of exactly 5 s and refuses one whose grid lasts longer, or one under 1 s", async () => {
    await accept(await seedErase({ start: 0, end: 5 }));
    await refused(await seedErase({ start: 0, end: 5.055 }), "server.mini_tool.eraseRange", { min: 1, max: 5 });
    await refused(await seedErase({ start: 0, end: 0.9 }), "server.mini_tool.eraseRange", { min: 1, max: 5 });
  });

  it("EA03 refuses an anchor outside the range", async () => {
    await refused(await seedErase({ start: 1, end: 3 }, { anchorFrame: 700 }), "server.mini_tool.anchorOutsideRange");
  });

  it("EA04 refuses while the tracking still runs", async () => {
    await refused(await seedErase({ start: 1, end: 3 }, { status: "running" }), "server.mini_tool.trackingRunning");
  });

  it("EA05 refuses a tracking analysis made for another selection", async () => {
    const f = await seedErase({ start: 1, end: 3 });
    f.body.draft.params = { ...f.body.draft.params, region: { box: { x: 0.5, y: 0.5, width: 0.2, height: 0.2 }, points: [] } };
    await refused(f, "server.mini_tool.trackingStale");
  });

  it("EA06 refuses a transparent source", async () => {
    await refused(await seedErase({ start: 1, end: 3 }, { transparent: true }), "server.mini_tool.transparentSource");
  });

  it("EA07 quotes and admits over a tracking made before the configured tracking profile changed", async () => {
    const f = await seedErase({ start: 1, end: 3 });
    settings.analyses.tracked_mask.profile = { ...TRACKED_PROFILE, version: "wavespeed-ai/sam3-video-rle-next", params: { ...TRACKED_PROFILE.params, default_prompt: "thing" } };
    await quoted(f);
    await accept(f);
  });

  // inner#1306 test plan §67.2 A04 (frames-split §5.4 派发行: the erase preparation is one job, never chunked, and is in the
  // 「任一作业超过一个块份额时受理拒绝」 check). The share holds a few composite frames per chunk but not the 3 s preparation.
  it("A04 refuses an erase whose single preparation job exceeds one chunk share, telling the user, with no durable effect", async () => {
    const f = await seedErase({ start: 1, end: 4 });
    settings.encoding.encoder.encode_pixels_per_second = 960 * 540;
    settings.encoding.max_parallel_chunks = 100_000;
    settings.encoding.chunk_share = (settings.encoding.encoder.start_seconds + 4) / (core.getNodeTaskConfig().default_budget_ms / 1000);
    const response = await post(f);
    const json = await response.json() as { error?: { message?: string } };
    expect(response.status).toBe(400);
    expect(json.error?.message).toEqual(expect.any(String));
    expect(await effects(f.body.run_id)).toEqual({ tasks: 0, rows: 0, holds: 0, jobs: 0 });
  });
});

describe("expand fresh admission (execution design §10.5)", () => {
  const WIDER: Frame = { x: -0.25, y: 0, width: 1.5, height: 1 };

  it("EX01 freezes the even layout, the default prompt, a seed and VACE on WaveSpeed, holding more than one 10 s window's price", async () => {
    const plan = await accept(await seedExpand(WIDER));
    expect(plan.layout).toEqual(planners.videoExpandLayout(WIDER, { width: 960, height: 540 }, 4096));
    expect(plan.prompt).toBe(miniTools.miniToolById("video.expand")?.prompt?.defaultText);
    expect(typeof plan.seed).toBe("number");
    expect(plan).toMatchObject({ tool: "video.expand", model: VACE, route: { mode: "upstream", upstream: "wavespeed" } });
    expect(plan.credits).toBeGreaterThan(await vaceCredits());
  });

  it("EX02 keeps the user's prompt when one is written", async () => {
    expect((await accept(await seedExpand(WIDER, { prompt: "a quiet beach" }))).prompt).toBe("a quiet beach");
  });

  it("EX03 refuses a target whose long side passes max_target_side", async () => {
    await refused(await seedExpand({ x: -1.65, y: 0, width: 4.3, height: 1 }), "server.mini_tool.expandTooLarge", { max: 4096 });
  });

  it("EX04 refuses a source longer than max_duration_seconds", async () => {
    Reflect.set(settings.executions, "video.expand", { ...executions()["video.expand"] as Record<string, unknown>, max_duration_seconds: 5 });
    await refused(await seedExpand(WIDER), "server.mini_tool.expandTooLong", { max: 5 });
  });

  it("EX05 refuses a transparent source", async () => {
    await refused(await seedExpand(WIDER, { transparent: true }), "server.mini_tool.transparentSource");
  });
});

// inner#2262 design §4: the span's stills are the frames beside it, the model is asked for whole seconds at the step that
// covers the source's area, and 4 to 30 s are the model's own (its catalog `duration`).
describe("segment retake fresh admission (inner#2262)", () => {
  const LIMITS = { min: 4, max: 30 };

  it("RT01 freezes a middle span with the stills beside it, the prompt and Seedance on WaveSpeed, holding more than its price", async () => {
    const f = await seedRetake({ start: 100, end: 910 });
    const plan = await accept(f);
    expect(plan).toMatchObject({ tool: "video.retake", model: SEEDANCE, route: { mode: "upstream", upstream: "wavespeed" },
      range: { start: 100, end: 910 }, head: 99, tail: 910, seconds: 4, resolution: "720p", still: { width: 960, height: 540 }, prompt: "He waves." });
    expect((plan.stageJobs as { stage: string; jobs: number }[])[0]).toEqual({ stage: "prepare", jobs: 2 });
    expect(plan.credits).toBeGreaterThan(await seedanceCredits());
    expect(await held(f.body.run_id)).toEqual([plan.credits]);
  });

  it("RT02 a span that closes the video takes one still, so the prompt decides how it ends", async () => {
    const plan = await accept(await seedRetake({ start: 0, end: 1011 }));
    expect(plan).toMatchObject({ head: 0, tail: null, seconds: 5 });
    expect((plan.stageJobs as { stage: string; jobs: number }[])[0]).toEqual({ stage: "prepare", jobs: 1 });
  });

  it("RT03 admits 30 s at the source's own resolution and refuses one frame more, one frame under 4 s, or a span past the video", async () => {
    const presented = at24(1920, 1080, 960);
    expect(await accept(await seedRetake({ start: 100, end: 820 }, { presented, credits: 10_000 }))).toMatchObject({ seconds: 30, resolution: "1080p" });
    await refused(await seedRetake({ start: 100, end: 821 }, { presented }), "server.mini_tool.retakeRange", LIMITS);
    await refused(await seedRetake({ start: 100, end: 195 }, { presented }), "server.mini_tool.retakeRange", LIMITS);
    await refused(await seedRetake({ start: 900, end: 1000 }, { presented }), "server.mini_tool.retakeRange", LIMITS);
  });

  it("RT04 refuses a video shorter than 4 s", async () => {
    await refused(await seedRetake({ start: 0, end: 95 }, { presented: at24(960, 540, 95) }), "server.mini_tool.retakeTooShort", { min: 4 });
  });

  it("RT05 refuses a picture the model's stills cannot have", async () => {
    await refused(await seedRetake({ start: 0, end: 120 }, { presented: at24(2600, 1000, 240) }), "server.mini_tool.retakeAspect", { min: 0.4, max: 2.5 });
  });

  it("RT06 refuses a transparent source", async () => {
    await refused(await seedRetake({ start: 100, end: 910 }, { transparent: true }), "server.mini_tool.transparentSource");
  });

  it("RT07 sends the prompt as plain text and refuses one with nothing left", async () => {
    expect(await accept(await seedRetake({ start: 100, end: 910 }, { prompt: "<b>He waves.</b>" }))).toMatchObject({ prompt: "He waves." });
    await refused(await seedRetake({ start: 100, end: 910 }, { prompt: " <p></p> " }), "server.mini_tool.retakePromptMissing");
  });

  // Design §5: the panel shows its estimate while the prompt is still being written; only the run asks for one.
  it("RT09 quotes a span whose prompt is still empty, and admission refuses it", async () => {
    const f = await seedRetake({ start: 100, end: 910 }, { prompt: "" });
    expect((await quoted(f)).credits).toBeGreaterThan(await seedanceCredits());
    await refused(f, "server.mini_tool.retakePromptMissing");
  });

  it("RT08 a longer or a larger span costs more", async () => {
    const credits = async (end: number, width: number, height: number): Promise<number> => (await quoted(await seedRetake({ start: 0, end }, { presented: at24(width, height, 960) }))).credits;
    const short = await credits(96, 1280, 720);
    expect(await credits(192, 1280, 720)).toBeGreaterThan(short * 1.5);
    expect(await credits(96, 1920, 1080)).toBeGreaterThan(short * 1.5);
  });
});

// §12.4 积分与运行闸门 and 账号自己的 key rows: the quote is computed by the same prepare, after the same key resolution,
// as the admission that holds it.
describe("erase and expand quote and hold (§12.4)", () => {
  const WIDER: Frame = { x: -0.25, y: 0, width: 1.5, height: 1 };
  const cases = [
    { tool: "erase", seed: (credits?: number): Promise<Fixture> => seedErase({ start: 1, end: 4 }, { credits }), model: BRIA, price: briaCredits },
    { tool: "expand", seed: (credits?: number): Promise<Fixture> => seedExpand(WIDER, { credits }), model: VACE, price: vaceCredits },
    { tool: "retake", seed: (credits?: number): Promise<Fixture> => seedRetake({ start: 100, end: 910 }, { credits }), model: SEEDANCE, price: seedanceCredits },
  ];

  it.each(cases)("QK01 $tool on our keys: the quote is {credits, ownKey: false} and admission holds exactly those credits, recording no key row", async ({ seed }) => {
    const f = await seed();
    const quote = await quoted(f);
    expect(quote.ownKey).toBe(false);
    expect(await effects(f.body.run_id)).toEqual({ tasks: 0, rows: 0, holds: 0, jobs: 0 });
    const plan = await accept(f);
    expect(plan.credits).toBe(quote.credits);
    expect(await held(f.body.run_id)).toEqual([quote.credits]);
    expect(await keyIdOf(f.body.run_id)).toBeNull();
  });

  it.each(cases)("QK02 $tool on the payer's key: the quote leaves the model out (ownKey true), admission holds exactly it and records the key row", async ({ seed, model, price }) => {
    const ours = await quoted(await seed());
    const f = await seed();
    const keyId = await payerKey(f, [model]);
    const quote = await quoted(f);
    expect(quote.ownKey).toBe(true);
    expect(quote.credits).toBeCloseTo(ours.credits - await price(), 2);
    // A planned run has a minimum, so a payer-key run always holds some container credits (execution-admission.service.ts).
    expect(quote.credits).toBeGreaterThanOrEqual(MIN_TASK_CREDIT_COST);
    await accept(f);
    expect(await held(f.body.run_id)).toEqual([quote.credits]);
    expect(await keyIdOf(f.body.run_id)).toBe(keyId);
    const [row] = await pg<{ text: string }[]>`SELECT row_to_json(t)::text AS text FROM tasks t WHERE id=${f.body.run_id}`;
    expect(row!.text).not.toContain(PAYER_KEY);
  });

  it.each(cases)("QK03 $tool on the payer's key still holds its container work, so a Studio with no credits is refused 402", async ({ seed, model }) => {
    const f = await seed(0);
    await payerKey(f, [model]);
    const response = await post(f);
    expect(response.status).toBe(402);
    expect(await effects(f.body.run_id)).toEqual({ tasks: 0, rows: 0, holds: 0, jobs: 0 });
  });

  it.each(cases)("QK04 $tool on a deployment with no WaveSpeed key is quoted and admitted on the payer's key", async ({ seed, model }) => {
    deploy(false);
    const f = await seed();
    const keyId = await payerKey(f, [model]);
    expect((await quoted(f)).ownKey).toBe(true);
    await accept(f);
    expect(await keyIdOf(f.body.run_id)).toBe(keyId);
  });

  it.each(cases)("QK05 $tool with no WaveSpeed key on either side is refused 503 at quote and at admission, with no durable effect", async ({ seed }) => {
    deploy(false);
    const f = await seed();
    expect((await quote(f)).status).toBe(503);
    expect((await post(f)).status).toBe(503);
    expect(await effects(f.body.run_id)).toEqual({ tasks: 0, rows: 0, holds: 0, jobs: 0 });
  });

  it("QK06 an erase whose tracking ran on the payer's key but whose eraser runs on ours holds Bria's price", async () => {
    const ours = await quoted(await seedErase({ start: 1, end: 4 }));
    const f = await seedErase({ start: 1, end: 4 });
    await payerKey(f, [SAM3]);
    const quote = await quoted(f);
    expect(quote).toEqual({ credits: ours.credits, ownKey: false });
  });
});

// A model call is priced at its own estimate, as remove-background and tracking price theirs; only the run as a whole has
// the task minimum, which its container credits already carry (`containerCredits`).
describe("erase and expand model calls have no per-call minimum", () => {
  const WIDER: Frame = { x: -0.25, y: 0, width: 1.5, height: 1 };
  const WAVESPEED = { mode: "upstream", upstream: "wavespeed" } as const;

  /**
   * One model call's estimate on the frozen route, unrounded as admission adds it.
   * @param model - The model.
   * @param seconds - The call's video seconds.
   * @param params - Its parameters.
   * @returns The credits.
   */
  const callCredits = async (model: string, seconds: number, params: Record<string, unknown> = {}): Promise<number> =>
    (await estimateModelCredits(model, { params, durations: { video: [seconds] }, sources: ["video"] }, WAVESPEED))!.credits;

  it("QK07 an erase whose Bria call costs under the minimum adds exactly its estimate to the quote", async () => {
    // A small multiplier puts every call far under the minimum.
    configure("0.01");
    const ours = await quoted(await seedErase({ start: 1, end: 4 }));
    const f = await seedErase({ start: 1, end: 4 });
    await payerKey(f, [BRIA]);
    const own = await quoted(f);
    const bria = await callCredits(BRIA, 3);
    expect(bria).toBeLessThan(MIN_TASK_CREDIT_COST);
    expect(ours.credits - own.credits).toBeCloseTo(bria, 6);
    expect(own.credits).toBeGreaterThanOrEqual(MIN_TASK_CREDIT_COST);
  });

  it("QK08 an expand over two windows adds the two windows' estimates, neither raised to the minimum", async () => {
    configure("0.01");
    Reflect.set(settings.executions, "video.expand", { ...executions()["video.expand"] as Record<string, unknown>,
      model: { name: VACE, max_window_seconds: 3, overlap_seconds: 0.625, model_fps: 16 } });
    const plan = await accept(await seedExpand(WIDER));
    const windows = plan.windows as { duration: number }[];
    expect(windows).toHaveLength(2);
    const f = await seedExpand(WIDER);
    await payerKey(f, [VACE]);
    const own = await quoted(f);
    let vace = 0;
    for (const window of windows) {
      const credits = await callCredits(VACE, window.duration, { duration: window.duration });
      expect(credits).toBeLessThan(MIN_TASK_CREDIT_COST);
      vace += credits;
    }
    expect(plan.credits - own.credits).toBeCloseTo(vace, 6);
    expect(own.credits).toBeGreaterThanOrEqual(MIN_TASK_CREDIT_COST);
  });
});
