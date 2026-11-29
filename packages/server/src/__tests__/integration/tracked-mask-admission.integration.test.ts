// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Tracking an erase selection (inner#1306 execution design §10.2–§10.4, §10.8; inner#2048 §12.3, §12.4): the tracked mask
 * analysis is checked again at admission, each refusal with its reason and no effect; it is quoted per tracking clip by
 * `POST /mini-tools/analyses/quote`, which answers `{credits, ownKey}` from the same preparation and key resolution
 * admission holds; on the payer's WaveSpeed key the SAM3 clips are left out of the credits and the key row is recorded;
 * and the host node's task row is labelled with the tool that asked for the analysis (`video.erase` for tracked_mask,
 * `video.split` for scene_cuts), which the task row shows as the tool's name.
 *
 * Real app, PG, Redis, holds and queue; the presentation snapshot at ingest is controlled. The source is 1011 frames of
 * 1/200 s (5.055 s, 960x540).
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import type * as shared from "@breatic/shared";
import { ceilToCreditCent, t as sharedT } from "@breatic/shared";
import { createProvider } from "@breatic/provider";
import { estimateModelCredits, initProvider, readProviderConfig } from "@breatic/domain";
import type { MiniToolAnalysisRecord } from "@breatic/shared/mini-tools";
import { seedDesignatedLot, seedStudioFixture, type StudioFixture } from "./studio-credit-fixtures.js";
import { presentedSource, type PresentedSource } from "./presentation-fixtures.js";

const outside = vi.hoisted(() => ({ snapshots: new Map<string, unknown>(), ingest: vi.fn(), config: vi.fn() }));
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof shared>(), videoPresentationAtIngest: outside.ingest }));
// The real config unless a case points it elsewhere; the loader freezes it, so a case swaps the getter's answer instead.
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof core>();
  outside.config.mockImplementation(actual.getMiniToolsConfig);
  return { ...actual, getMiniToolsConfig: outside.config };
});

const SAM3 = "sam3-video-rle";
const SECRET = randomBytes(32);
const RING = { current: "t1", keys: { t1: SECRET } };
const PAYER_KEY = "ws-payer-key-never-stored";

interface Fixture extends StudioFixture { cookie: string; sourceURL: string; presented: PresentedSource }
type Request = Record<string, unknown> & { analysisRunId: string; hostNodeId: string; params: Record<string, unknown> };
interface Quote { credits: number; ownKey: boolean }

let pg: ReturnType<typeof core.createPgClient>;
let app: Hono;
let publicUrl: (key: string) => string;

/**
 * Configure a real paid admission with BYOK on.
 * @throws {Error} On invalid configuration.
 */
function configure(): void {
  core.initCore({ ...process.env, PAYMENT_ENABLED: "true", CREDIT_MULTIPLIER: "1", STRIPE_SECRET_KEY: "sk_test_unused_tracking",
    STRIPE_WEBHOOK_SECRET: "whsec_unused_tracking", UPLOAD_BASE_URL: "https://assets.example.test",
    BYOK_ENABLED: "true", PROVIDER_KEY_SECRET_ID: "t1", PROVIDER_KEY_SECRETS: JSON.stringify({ t1: SECRET.toString("hex") }) });
}

/**
 * Build this process's provider with or without the deployment's own WaveSpeed key.
 * @param wavespeed - Whether the deployment has one.
 */
function deploy(wavespeed: boolean): void {
  initProvider(createProvider({ config: readProviderConfig(), keyOf: (name: string) => (wavespeed && name === "WAVESPEED_API_KEY" ? "deployment-suite-key" : undefined),
    llmMaxRetries: 0, cleanText: (text: string) => text }));
}

beforeAll(async () => {
  configure(); deploy(true); core.loadLocales();
  pg = core.createPgClient(inject("DATABASE_URL"), { name: "tracked-mask-admission", max: 6 });
  const storage = await core.getStorageAdapter(); publicUrl = storage.publicUrl.bind(storage);
  app = (await import("@server/app.js")).createApp();
});
beforeEach(() => {
  configure(); deploy(true);
  outside.ingest.mockReset().mockImplementation(async (_url: string, _secret: string, input: { action: string; storageKey: string }): Promise<unknown> => {
    const snapshot = outside.snapshots.get(input.storageKey);
    if (input.action !== "read" || !snapshot) throw new Error(`Unexpected presentation admission ${input.action}`);
    return structuredClone(snapshot);
  });
});
afterAll(async () => { await pg.end(); core.initCore(process.env); initProvider(); });

/**
 * A funded project with a registered source.
 * @param options - Transparency and credits.
 * @param options.transparent - A source whose playback is alpha-packed.
 * @param options.credits - The Studio's credits; 1000 when absent.
 * @returns The fixture.
 */
async function seed(options: { transparent?: boolean; credits?: number } = {}): Promise<Fixture> {
  const target = await seedStudioFixture(pg, "tracking");
  await pg`INSERT INTO project_members (project_id,user_id,role) VALUES (${target.projectId},${target.userId},'owner')`;
  if ((options.credits ?? 1000) > 0) await seedDesignatedLot(pg, target, options.credits ?? 1000);
  const sourceId = randomUUID(); const sourceKey = `video/tracking/${sourceId}.mp4`; const hash = randomBytes(32).toString("hex");
  await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,width,height,duration_seconds)
    VALUES (${sourceId},${target.studioId},${hash},${sourceKey},${publicUrl(sourceKey)},4096,'video/mp4','video','upload',${target.userId},960,540,5.055)`;
  const presented = await presentedSource(hash, sourceKey, publicUrl, { transparent: options.transparent });
  outside.snapshots.set(sourceKey, presented.snapshot);
  const token = randomBytes(24).toString("hex");
  await core.setSession(core.getRedis(), token, target.userId);
  return { ...target, cookie: `${core.sessionCookieName()}=${token}`, sourceURL: publicUrl(sourceKey), presented };
}

/**
 * A tracked mask request over a range with an anchor.
 * @param f - The fixture.
 * @param range - The range in seconds, sent as frames of the 200 fps grid.
 * @param range.start - Its start.
 * @param range.end - Its end.
 * @param anchorFrame - The anchor's grid frame.
 * @returns The request.
 */
function tracked(f: Fixture, range: { start: number; end: number }, anchorFrame: number): Request {
  const hostNodeId = randomUUID();
  return {
    analysisRunId: randomUUID(), projectId: f.projectId, spaceId: randomUUID(), hostNodeId, draftId: randomUUID(), revision: randomUUID(), kind: "tracked_mask",
    source: { nodeId: hostNodeId, canonicalURL: f.sourceURL, mediaInfo: { width: 960, height: 540, duration: 5.055, mimeType: "video/mp4" } },
    params: { range: { start: Math.round(range.start * 200), end: Math.round(range.end * 200) }, anchor: { frameIndex: anchorFrame },
      region: { box: { x: 0.1, y: 0.1, width: 0.4, height: 0.6 }, points: [] }, trackingPrompt: "the selected person" },
    presentationRef: f.presented.presentationRef,
  };
}

/**
 * POST to an analysis route as the fixture's user.
 * @param f - The fixture.
 * @param path - The path under /api/v1/mini-tools/analyses.
 * @param body - The request.
 * @returns The response.
 */
async function post(f: Fixture, path: "" | "/quote", body: unknown): Promise<Response> {
  return app.request(`/api/v1/mini-tools/analyses${path}`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), Cookie: f.cookie }, body: JSON.stringify(body) });
}

/**
 * Require an admission.
 * @param f - The fixture.
 * @param body - The request.
 * @returns The accepted record.
 */
async function accepted(f: Fixture, body: Request): Promise<MiniToolAnalysisRecord> {
  const response = await post(f, "", body);
  expect(response.status, await response.clone().text()).toBe(201);
  return ((await response.json()) as { data: MiniToolAnalysisRecord }).data;
}

/**
 * Require a quote.
 * @param f - The fixture.
 * @param body - The request.
 * @returns It.
 */
async function quoted(f: Fixture, body: Request): Promise<Quote> {
  const response = await post(f, "/quote", body);
  expect(response.status, await response.clone().text()).toBe(200);
  return ((await response.json()) as { data: Quote }).data;
}

/**
 * The effects an analysis left.
 * @param id - The analysis.
 * @returns Its task and row counts, holds and key row.
 */
async function effects(id: string): Promise<{ tasks: number; rows: number; holds: number[]; keyId: string | null }> {
  const tasks = await pg<{ key_id: string | null }[]>`SELECT key_id FROM tasks WHERE id=${id}`;
  const [rows] = await pg<{ n: number }[]>`SELECT count(*)::int AS n FROM node_tasks WHERE task_id=${id}`;
  const holds = await pg<{ amount: number }[]>`SELECT amount::float8 AS amount FROM credit_holds WHERE reference_id=${id}`;
  return { tasks: tasks.length, rows: rows!.n, holds: holds.map((row) => row.amount), keyId: tasks[0]?.key_id ?? null };
}

/**
 * Require a 400 refusal with its message and no durable effect.
 * @param f - The fixture.
 * @param body - The request.
 * @param key - The message key.
 * @param params - Its ICU values.
 */
async function refused(f: Fixture, body: Request, key: string, params?: Record<string, number>): Promise<void> {
  const response = await post(f, "", body);
  const json = await response.json() as { error?: { message?: string } };
  expect({ status: response.status, message: json.error?.message }).toEqual({ status: 400, message: sharedT(key, params) });
  expect(await effects(body.analysisRunId)).toEqual({ tasks: 0, rows: 0, holds: [], keyId: null });
}

/**
 * Give the payer a WaveSpeed key and point SAM3 at it.
 * @param f - The fixture.
 * @returns The key row.
 */
async function payerKey(f: Fixture): Promise<string> {
  const saved = await core.accountProviderKeysRepo.saveKey({ userId: f.userId, upstream: "wavespeed", ciphertext: core.sealProviderKey(PAYER_KEY, RING), displayHint: "ws-…ored" });
  await core.accountModelUpstreamsRepo.setModelUpstream(f.userId, SAM3, "wavespeed");
  return saved.id;
}

/** One SAM3 clip's price: its encoded seconds rounded up with a 3 s floor (`config/provider/media/video.yaml`). */
const clipCredits = async (seconds: number): Promise<number> => ceilToCreditCent((await estimateModelCredits(SAM3, { params: {}, durations: { video: [seconds] }, sources: ["video"] }))!.credits);

describe("tracked mask admission checks (execution design §10.2–§10.4)", () => {
  it("TQ01 refuses an anchor outside the range", async () => {
    const f = await seed();
    await refused(f, tracked(f, { start: 1, end: 3 }, 700), "server.mini_tool.anchorOutsideRange");
  });

  it("TQ02 refuses a range whose model grid lasts longer than 5 s or under 1 s", async () => {
    const f = await seed();
    await refused(f, tracked(f, { start: 0, end: 5.055 }, 0), "server.mini_tool.eraseRange", { min: 1, max: 5 });
    await refused(f, tracked(f, { start: 0, end: 0.9 }, 0), "server.mini_tool.eraseRange", { min: 1, max: 5 });
  });

  it("TQ03 refuses a transparent source", async () => {
    const f = await seed({ transparent: true });
    await refused(f, tracked(f, { start: 1, end: 3 }, 200), "server.mini_tool.transparentSource");
  });

  it("TQ04 holds more for an anchor inside the range, two clips each at the tracker's own floor, than for one on its first frame", async () => {
    const f = await seed();
    const first = tracked(f, { start: 0, end: 5 }, 0);
    const middle = tracked(f, { start: 0, end: 5 }, 500);
    await accepted(f, first);
    await accepted(f, middle);
    const [one] = (await effects(first.analysisRunId)).holds;
    const [two] = (await effects(middle.analysisRunId)).holds;
    // One 5 s clip against two 2.5 s clips, each priced at the 3 s floor, plus the reverse clip's preparation and the join.
    expect(two! - one!).toBeGreaterThanOrEqual(2 * await clipCredits(2.5) - await clipCredits(5));
  });

  // Canvas design §4 erase row: the estimate beside "Track selection" is the server's quote of the request the press sends.
  it("TQ05 quotes {credits, ownKey: false} exactly what admitting the same request holds, and writes nothing", async () => {
    const f = await seed();
    const body = tracked(f, { start: 0, end: 5 }, 500);
    const quote = await quoted(f, body);
    expect(quote.ownKey).toBe(false);
    expect(await effects(body.analysisRunId)).toEqual({ tasks: 0, rows: 0, holds: [], keyId: null });
    await accepted(f, body);
    expect(await effects(body.analysisRunId)).toEqual({ tasks: 1, rows: 1, holds: [quote.credits], keyId: null });
  });

  it("TQ06 refuses a quote as admission would refuse the request", async () => {
    const f = await seed();
    const response = await post(f, "/quote", tracked(f, { start: 1, end: 3 }, 700));
    const json = await response.json() as { error?: { message?: string } };
    expect({ status: response.status, message: json.error?.message }).toEqual({ status: 400, message: sharedT("server.mini_tool.anchorOutsideRange") });
  });

  // Canvas design §4 erase row: once tracking is billed, the same place shows what it used; GET carries it as `usage`.
  it("TQ07 reads a billed analysis with the credits it was charged as its usage", async () => {
    const f = await seed();
    const body = tracked(f, { start: 0, end: 5 }, 0);
    const record = await accepted(f, body);
    expect(record.usage).toEqual([]);
    await pg`UPDATE tasks SET billed_credits = 6.25, billed_at = now() WHERE id = ${body.analysisRunId}`;
    const read = await app.request(`/api/v1/mini-tools/analyses/${body.analysisRunId}`, { headers: { Cookie: f.cookie } });
    expect(((await read.json()) as { data: MiniToolAnalysisRecord }).data.usage).toEqual([{ credits: 6.25 }]);
  });
});

describe("tracked mask quote and hold on the payer's key (§12.4 账号自己的 key)", () => {
  it("TQ08 leaves the SAM3 clips out of the credits (ownKey true), holds exactly the quote and records the key row", async () => {
    const plain = await seed();
    const ours = await quoted(plain, tracked(plain, { start: 0, end: 5 }, 500));
    const f = await seed();
    const keyId = await payerKey(f);
    const body = tracked(f, { start: 0, end: 5 }, 500);
    const quote = await quoted(f, body);
    expect(quote.ownKey).toBe(true);
    // The forward clip [500, 1000) and the reverse clip [0, 500] are 2.5 s and 2.505 s, each at the 3 s floor.
    expect(quote.credits).toBeCloseTo(ours.credits - 2 * await clipCredits(2.5), 2);
    await accepted(f, body);
    expect(await effects(body.analysisRunId)).toEqual({ tasks: 1, rows: 1, holds: [quote.credits], keyId });
    const [row] = await pg<{ text: string }[]>`SELECT row_to_json(t)::text AS text FROM tasks t WHERE id=${body.analysisRunId}`;
    expect(row!.text).not.toContain(PAYER_KEY);
  });

  it("TQ09 is quoted and admitted on the payer's key on a deployment with no WaveSpeed key", async () => {
    deploy(false);
    const f = await seed();
    const keyId = await payerKey(f);
    const body = tracked(f, { start: 0, end: 5 }, 500);
    expect((await quoted(f, body)).ownKey).toBe(true);
    await accepted(f, body);
    expect((await effects(body.analysisRunId)).keyId).toBe(keyId);
  });

  it("TQ10 with no WaveSpeed key on either side is refused 503 at quote and at admission", async () => {
    deploy(false);
    const f = await seed();
    const body = tracked(f, { start: 0, end: 5 }, 500);
    expect((await post(f, "/quote", body)).status).toBe(503);
    expect((await post(f, "", body)).status).toBe(503);
    expect(await effects(body.analysisRunId)).toEqual({ tasks: 0, rows: 0, holds: [], keyId: null });
  });
});

// A run freezes its model route at admission (`miniToolRunRoute(keys)`); a tracking analysis freezes its tracker's the same
// way, so its SAM3 calls never follow a configuration changed after the user pressed.
describe("the tracker's route is frozen at admission (§12.4)", () => {
  /**
   * The route an accepted analysis froze.
   * @param id - The analysis.
   * @returns Its frozen route, if any.
   */
  const frozenRoute = async (id: string): Promise<unknown> => {
    const [row] = await pg<{ params: { analysis: { route?: unknown } } }[]>`SELECT params FROM tasks WHERE id=${id}`;
    return row!.params.analysis.route;
  };

  it("TQ13 freezes the measured upstream on our keys and the payer's chosen upstream on the payer's key", async () => {
    const plain = await seed();
    const ours = tracked(plain, { start: 0, end: 5 }, 500);
    await accepted(plain, ours);
    expect(await frozenRoute(ours.analysisRunId)).toEqual({ mode: "upstream", upstream: core.getMiniToolsConfig().model_upstream });
    // The payer chose WaveSpeed, which is also where our models were measured: point the measured upstream elsewhere so
    // the payer's frozen route can only have come from the payer's key.
    const measured = core.getMiniToolsConfig();
    const restore = outside.config.getMockImplementation();
    outside.config.mockImplementation(() => ({ ...measured, model_upstream: "measured-elsewhere" }));
    try {
      expect(core.getMiniToolsConfig().model_upstream).toBe("measured-elsewhere");
      const f = await seed();
      await payerKey(f);
      const own = tracked(f, { start: 0, end: 5 }, 500);
      await accepted(f, own);
      expect(await frozenRoute(own.analysisRunId)).toEqual({ mode: "upstream", upstream: "wavespeed" });
    } finally {
      outside.config.mockImplementation(restore ?? ((): typeof measured => measured));
    }
  });
});

describe("the host task row names the tool that asked for the analysis (§12.3)", () => {
  it("TQ11 a tracked mask analysis's host row is labelled video.erase", async () => {
    const f = await seed();
    const body = tracked(f, { start: 0, end: 5 }, 0);
    await accepted(f, body);
    const rows = await pg<{ node_id: string; label: string }[]>`SELECT node_id, label FROM node_tasks WHERE task_id=${body.analysisRunId}`;
    expect([...rows]).toEqual([{ node_id: body.hostNodeId, label: "video.erase" }]);
  });

  it("TQ12 a scene cuts analysis's host row is labelled video.split", async () => {
    const f = await seed();
    const body = { ...tracked(f, { start: 0, end: 5 }, 0), kind: "scene_cuts", params: { range: { start: 0, end: 1000 } } };
    await accepted(f, body);
    const rows = await pg<{ node_id: string; label: string }[]>`SELECT node_id, label FROM node_tasks WHERE task_id=${body.analysisRunId}`;
    expect([...rows]).toEqual([{ node_id: body.hostNodeId, label: "video.split" }]);
  });
});
