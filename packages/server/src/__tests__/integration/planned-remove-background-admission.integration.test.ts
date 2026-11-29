// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Remove-background execution quote and admission (inner#2048, execution design §11.2 路由, §11.5, §12.4 积分与运行闸门,
 * 账号自己的 key and 去背景报价请求 rows).
 *
 * Real HTTP middleware, PG, Redis, holds and queue; only the external presentation snapshot (ingest) is controlled. The
 * presented source is 5.055 s, so the model is priced on 6 s: 0.05 dollars a second, 30 credits at multiplier 1; the
 * standard-4 container work is at its 300 s floor, the 5-credit planned-run minimum. On our keys the quote is 35; on the
 * payer's key the model is the payer's and the quote is the container work alone, 5, with `ownKey: true`. Admission holds
 * exactly the quote and records the key row; a deployment with no WaveSpeed key runs on the payer's; with neither, quote
 * and admission answer 503.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import type * as shared from "@breatic/shared";
import { createProvider } from "@breatic/provider";
import { initProvider, readProviderConfig } from "@breatic/domain";
import { seedDesignatedLot, seedStudioFixture, type StudioFixture } from "./studio-credit-fixtures.js";
import { presentedSource } from "./presentation-fixtures.js";

const outside = vi.hoisted(() => ({ snapshots: new Map<string, unknown>(), ingest: vi.fn() }));
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof shared>(), videoPresentationAtIngest: outside.ingest }));

const MODEL = "bria-fibo-video-background-remover";
const SECRET = randomBytes(32);
const RING = { current: "t1", keys: { t1: SECRET } };
const PAYER_KEY = "ws-payer-key-never-stored";

interface Fixture extends StudioFixture { cookie: string; body: Record<string, unknown> & { run_id: string } }
interface Quote { credits: number; ownKey: boolean }

let pg: ReturnType<typeof core.createPgClient>;
let app: Hono;
let publicUrl: (key: string) => string;

/**
 * Configure a real paid admission with BYOK on.
 * @throws {Error} On invalid configuration.
 */
function configure(): void {
  core.initCore({ ...process.env, PAYMENT_ENABLED: "true", CREDIT_MULTIPLIER: "1", STRIPE_SECRET_KEY: "sk_test_unused_remove_bg",
    STRIPE_WEBHOOK_SECRET: "whsec_unused_remove_bg", UPLOAD_BASE_URL: "https://assets.example.test",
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
  configure(); deploy(true); core.loadLocales(); core.initLogger("remove-background-admission");
  pg = core.createPgClient(inject("DATABASE_URL"), { name: "remove-background-admission", max: 6 });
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
 * A funded project with a registered 5.055 s source and a remove-background request over it.
 * @param credits - The Studio's credits.
 * @returns The fixture.
 */
async function seed(credits = 1000): Promise<Fixture> {
  const target = await seedStudioFixture(pg, "remove-bg");
  await pg`INSERT INTO project_members (project_id,user_id,role) VALUES (${target.projectId},${target.userId},'editor')`;
  if (credits > 0) await seedDesignatedLot(pg, target, credits);
  const sourceId = randomUUID(); const sourceKey = `video/remove-bg/${sourceId}.mp4`; const hash = randomBytes(32).toString("hex");
  await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,width,height,duration_seconds)
    VALUES (${sourceId},${target.studioId},${hash},${sourceKey},${publicUrl(sourceKey)},4096,'video/mp4','video','upload',${target.userId},960,540,5.055)`;
  const presented = await presentedSource(hash, sourceKey, publicUrl);
  outside.snapshots.set(sourceKey, presented.snapshot);
  const token = randomBytes(24).toString("hex");
  await core.setSession(core.getRedis(), token, target.userId);
  const body = { tool: "video.remove-bg", project_id: target.projectId, space_id: randomUUID(), run_id: randomUUID(),
    draft: { version: 1, draftId: randomUUID(), revision: randomUUID(),
      source: { nodeId: randomUUID(), canonicalURL: publicUrl(sourceKey), mediaInfo: { width: 960, height: 540, duration: 5.055, mimeType: "video/mp4" } }, inputs: [], params: {} },
    analysis_refs: [], presentation_ref: presented.presentationRef, outputs: [{ outputIndex: 0, nodeId: randomUUID(), recipe: { kind: "remove-bg" } }] };
  return { ...target, cookie: `${core.sessionCookieName()}=${token}`, body };
}

/**
 * POST to a mini-tool route as the fixture's user.
 * @param f - The fixture.
 * @param path - `/mini-tools` or `/mini-tools/quote`.
 * @returns The response.
 */
async function post(f: Fixture, path: string): Promise<Response> {
  return app.request(`/api/v1${path}`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), Cookie: f.cookie }, body: JSON.stringify(f.body) });
}

/**
 * Require a quote.
 * @param f - The fixture.
 * @returns It.
 */
async function quoted(f: Fixture): Promise<Quote> {
  const response = await post(f, "/mini-tools/quote");
  expect(response.status, await response.clone().text()).toBe(200);
  return ((await response.json()) as { data: Quote }).data;
}

/**
 * Require an admission.
 * @param f - The fixture.
 * @returns The frozen plan.
 */
async function accept(f: Fixture): Promise<Record<string, unknown>> {
  const response = await post(f, "/mini-tools");
  expect(response.status, await response.clone().text()).toBe(201);
  const [row] = await pg<{ params: { miniToolExecution: Record<string, unknown> } }[]>`SELECT params FROM tasks WHERE id=${f.body.run_id}`;
  return row!.params.miniToolExecution;
}

/**
 * A run's holds and key row, and how many tasks it opened.
 * @param f - The fixture.
 * @returns Them.
 */
async function effects(f: Fixture): Promise<{ tasks: number; holds: number[]; keyId: string | null }> {
  const tasks = await pg<{ key_id: string | null }[]>`SELECT key_id FROM tasks WHERE id=${f.body.run_id}`;
  const holds = await pg<{ amount: number }[]>`SELECT amount::float8 AS amount FROM credit_holds WHERE reference_id=${f.body.run_id}`;
  return { tasks: tasks.length, holds: holds.map((row) => row.amount), keyId: tasks[0]?.key_id ?? null };
}

/**
 * Give the payer a WaveSpeed key and point the remover at it.
 * @param f - The fixture.
 * @returns The key row.
 */
async function payerKey(f: Fixture): Promise<string> {
  const saved = await core.accountProviderKeysRepo.saveKey({ userId: f.userId, upstream: "wavespeed", ciphertext: core.sealProviderKey(PAYER_KEY, RING), displayHint: "ws-…ored" });
  await core.accountModelUpstreamsRepo.setModelUpstream(f.userId, MODEL, "wavespeed");
  return saved.id;
}

describe("remove-background quote and admission (§12.4)", () => {
  it("RA01 on our keys quotes {credits: 35, ownKey: false}, writes nothing, then holds 35 and freezes the remover on WaveSpeed with no key row", async () => {
    const f = await seed();
    expect(await quoted(f)).toEqual({ credits: 35, ownKey: false });
    expect(await effects(f)).toEqual({ tasks: 0, holds: [], keyId: null });
    const plan = await accept(f);
    expect(plan).toMatchObject({ credits: 35, model: MODEL, route: { mode: "upstream", upstream: "wavespeed" } });
    expect(plan).not.toHaveProperty("provider");
    expect(await effects(f)).toEqual({ tasks: 1, holds: [35], keyId: null });
  });

  it("RA02 on the payer's key quotes only the container work {credits: 5, ownKey: true}, holds exactly that and records the key row, never the key", async () => {
    const f = await seed();
    const keyId = await payerKey(f);
    expect(await quoted(f)).toEqual({ credits: 5, ownKey: true });
    await accept(f);
    expect(await effects(f)).toEqual({ tasks: 1, holds: [5], keyId });
    const [row] = await pg<{ text: string }[]>`SELECT row_to_json(t)::text AS text FROM tasks t WHERE id=${f.body.run_id}`;
    expect(row!.text).not.toContain(PAYER_KEY);
  });

  it("RA03 on the payer's key still needs the container credits: a Studio with none is refused 402 with no task", async () => {
    const f = await seed(0);
    await payerKey(f);
    expect((await post(f, "/mini-tools")).status).toBe(402);
    expect(await effects(f)).toEqual({ tasks: 0, holds: [], keyId: null });
  });

  it("RA04 a deployment with no WaveSpeed key quotes and admits on the payer's key", async () => {
    deploy(false);
    const f = await seed();
    const keyId = await payerKey(f);
    expect(await quoted(f)).toEqual({ credits: 5, ownKey: true });
    await accept(f);
    expect(await effects(f)).toEqual({ tasks: 1, holds: [5], keyId });
  });

  it("RA05 with no WaveSpeed key on either side quote and admission answer 503 with no task", async () => {
    deploy(false);
    const f = await seed();
    expect((await post(f, "/mini-tools/quote")).status).toBe(503);
    expect((await post(f, "/mini-tools")).status).toBe(503);
    expect(await effects(f)).toEqual({ tasks: 0, holds: [], keyId: null });
  });

  it("RA06 a key whose model the payer did not point at WaveSpeed runs on our keys", async () => {
    const f = await seed();
    await core.accountProviderKeysRepo.saveKey({ userId: f.userId, upstream: "wavespeed", ciphertext: core.sealProviderKey(PAYER_KEY, RING), displayHint: "ws-…ored" });
    expect(await quoted(f)).toEqual({ credits: 35, ownKey: false });
    await accept(f);
    expect(await effects(f)).toEqual({ tasks: 1, holds: [35], keyId: null });
  });
});
