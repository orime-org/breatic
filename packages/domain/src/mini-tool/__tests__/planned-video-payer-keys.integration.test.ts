// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.4 "账号自己的 key" row, resolution, quote, admission check and hold, for the planned
 * video tools and the tracked_mask analysis:
 *
 * - `prepare` (execution-admission.service.ts) and the analysis plan freeze resolve the payer's keys once at their start
 *   with `resolveKeys({ projectId }, { kind: "media", model })`; the quote and the admission run the same `prepare`, so
 *   the quote is the number admission freezes and holds.
 * - The quote answers `{ credits, ownKey }`: `credits` counts only what we pay (container work and model steps the
 *   deployment pays), `ownKey` says the model steps go out on the payer's key.
 * - The hold is per step: a payer-paid model step is not held (no whole-run `creditsToHold`); the task row records the
 *   key row (`taskKeyRows`).
 * - A 503 is answered only when neither the deployment nor the payer has a key the model can run on; a deployment
 *   without a WaveSpeed key admits a payer who has one.
 * - §12.7 性质测试, the quote and hold half: for any combination of deployment and payer keys, quote == hold == the
 *   estimate of our part.
 *
 * Real PostgreSQL, the shipped provider configuration with the deployment's keys set per case, a sealed account key
 * saved the way the settings route saves it. The ingest snapshot of the selected version is faked as in
 * execution-admission.integration.test.ts; nothing reaches an upstream.
 */
import crypto from "node:crypto";
import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type * as shared from "@breatic/shared";
import { accountModelUpstreamsRepo, accountProviderKeysRepo, createPgClient, getStorageAdapter, initCore, loadLocales, sealProviderKey } from "@breatic/core";
import { createProvider } from "@breatic/provider";
import type { MiniToolAnalysisRequest, MiniToolPlannedRequest } from "@breatic/shared/mini-tools";
import {
  acceptMiniToolExecution, initProvider, miniToolAnalysisService, quoteMiniToolExecution, readProviderConfig, type AcceptedMiniToolExecution,
} from "@domain/index.js";
import { resetModelCatalog } from "@domain/model-catalog/model-catalog.js";
import { seedStudioFixture } from "../../../../server/src/__tests__/integration/studio-credit-fixtures.js";
import { presentedSource, type PresentedSource } from "../../../../server/src/__tests__/integration/presentation-fixtures.js";

const outside = vi.hoisted(() => ({ snapshots: new Map<string, unknown>() }));
vi.mock("@breatic/shared", async (original) => ({
  ...await original<typeof shared>(),
  videoPresentationAtIngest: vi.fn(async (_url: string, _secret: string, input: { action: string; storageKey: string }): Promise<unknown> => {
    const snapshot = outside.snapshots.get(input.storageKey);
    if (!snapshot) throw new Error("Unseeded external presentation snapshot");
    return structuredClone(snapshot);
  }),
}));

const SECRET = crypto.randomBytes(32);
const RING = { current: "t1", keys: { t1: SECRET } };
const REMOVER = "bria-fibo-video-background-remover";
const VACE = "wan-2.1-14b-vace";
const SAM3 = "sam3-video-rle";
/** WaveSpeed's price for the remover on the fixture's 5.055 s source: 0.05 USD per started second, 6 s, at multiplier 1. */
const REMOVER_CREDITS = 30;
/** One VACE window of a 5.055 s source requests duration 10 (its span is over 5 s): 0.45 USD at the standard frame, multiplier 1. */
const VACE_CREDITS = 45;

let pg: ReturnType<typeof createPgClient>;
let publicUrl: (key: string) => string;

/** The deployment's own keys, by the variable each upstream reads. */
const deployed = new Set<string>();

/**
 * This process's core, provider and catalog with only these deployment keys set and bring-your-own-key on.
 * @param envNames - The variables the deployment has a key in.
 */
function deploy(...envNames: string[]): void {
  initCore({ ...process.env, PAYMENT_ENABLED: "false", CREDIT_MULTIPLIER: "1", UPLOAD_BASE_URL: "https://assets.example.test",
    BYOK_ENABLED: "true", PROVIDER_KEY_SECRET_ID: "t1", PROVIDER_KEY_SECRETS: JSON.stringify({ t1: SECRET.toString("hex") }) });
  deployed.clear();
  for (const name of envNames) deployed.add(name);
  initProvider(createProvider({ config: readProviderConfig(), keyOf: (name: string) => (deployed.has(name) ? "deployment-suite-key" : undefined), llmMaxRetries: 0, cleanText: (text: string) => text }));
  resetModelCatalog();
}

beforeAll(async () => {
  deploy("WAVESPEED_API_KEY");
  loadLocales();
  pg = createPgClient(inject("DATABASE_URL"), { name: "planned-video-payer-keys", max: 6 });
  const storage = await getStorageAdapter();
  publicUrl = storage.publicUrl.bind(storage);
});
beforeEach(() => { deploy("WAVESPEED_API_KEY"); });
afterAll(async () => { await pg.end(); initCore(process.env); resetModelCatalog(); });

interface Fixture { userId: string; studioId: string; projectId: string; spaceId: string; sourceURL: string; presented: PresentedSource }

/**
 * A Studio admin who owns a project and a registered 5.055 s source with its selected version.
 * @returns The fixture.
 * @throws {Error} On a fixture SQL failure.
 */
async function seed(): Promise<Fixture> {
  const { userId, studioId, projectId } = await seedStudioFixture(pg, "payer-keys");
  await pg`INSERT INTO project_members (project_id,user_id,role) VALUES (${projectId},${userId},'owner')`;
  const assetId = crypto.randomUUID(); const hash = crypto.randomBytes(32).toString("hex");
  const sourceKey = `video/payer-keys/${assetId}.mp4`; const sourceURL = publicUrl(sourceKey);
  await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,width,height,duration_seconds)
    VALUES (${assetId},${studioId},${hash},${sourceKey},${sourceURL},4096,'video/mp4','video','upload',${userId},960,540,5.055)`;
  const presented = await presentedSource(hash, sourceKey, publicUrl);
  outside.snapshots.set(sourceKey, presented.snapshot);
  return { userId, studioId, projectId, spaceId: crypto.randomUUID(), sourceURL, presented };
}

/**
 * Give the Studio's payer a WaveSpeed key and point these models at it, as the settings route saves them.
 * @param f - The fixture.
 * @param models - The models the payer points at WaveSpeed.
 * @returns The key row's id.
 */
async function payerKey(f: Fixture, ...models: string[]): Promise<string> {
  const saved = await accountProviderKeysRepo.saveKey({ userId: f.userId, upstream: "wavespeed", ciphertext: sealProviderKey("ws-account-key-never-stored", RING), displayHint: "ws…1234" });
  for (const model of models) await accountModelUpstreamsRepo.setModelUpstream(f.userId, model, "wavespeed");
  return saved.id;
}

/**
 * A fresh request of a tool on the fixture's source.
 * @param f - The fixture.
 * @param tool - The tool.
 * @returns The request.
 */
function request(f: Fixture, tool: "video.remove-bg" | "video.expand"): MiniToolPlannedRequest {
  const source = { nodeId: crypto.randomUUID(), canonicalURL: f.sourceURL, mediaInfo: { width: 960, height: 540, duration: 5.055, mimeType: "video/mp4" } };
  const params = tool === "video.remove-bg" ? {} : { frame: { x: -0.25, y: 0, width: 1.5, height: 1 }, ratio: "free", prompt: "" };
  return { tool, project_id: f.projectId, space_id: f.spaceId, run_id: crypto.randomUUID(),
    draft: { version: 1, draftId: crypto.randomUUID(), revision: crypto.randomUUID(), source, inputs: [], params },
    analysis_refs: [], outputs: [{ outputIndex: 0, nodeId: crypto.randomUUID(), recipe: { kind: tool === "video.remove-bg" ? "remove-bg" : "expand" } }],
    presentation_ref: f.presented.presentationRef } as unknown as MiniToolPlannedRequest;
}

/**
 * A fresh tracked_mask analysis request on the fixture's source (execution design §10.2): anchor at the range's start, so
 * one forward SAM3 segment.
 * @param f - The fixture.
 * @returns The request.
 */
function trackingRequest(f: Fixture): MiniToolAnalysisRequest {
  return { analysisRunId: crypto.randomUUID(), projectId: f.projectId, spaceId: f.spaceId, hostNodeId: crypto.randomUUID(), draftId: crypto.randomUUID(), revision: crypto.randomUUID(),
    source: { nodeId: crypto.randomUUID(), canonicalURL: f.sourceURL, mediaInfo: { width: 960, height: 540, duration: 5.055, mimeType: "video/mp4" } },
    presentationRef: f.presented.presentationRef, kind: "tracked_mask",
    params: { range: { start: 0, end: 400 }, anchor: { frameIndex: 0 }, region: { box: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 }, points: [] }, trackingPrompt: "" } } as unknown as MiniToolAnalysisRequest;
}

/**
 * Admit a request with a hold that records what it is asked to hold.
 * @param f - The fixture.
 * @param body - The request.
 * @returns What was held (null when nothing was) and the frozen plan.
 */
async function admit(f: Fixture, body: MiniToolPlannedRequest): Promise<{ held: number | null; accepted: AcceptedMiniToolExecution }> {
  let held: number | null = null; let accepted: AcceptedMiniToolExecution | undefined;
  await acceptMiniToolExecution(body, f.userId, async (plan) => { accepted = plan; return "pending"; }, async (_taskId, credits) => { held = credits; });
  if (accepted === undefined) throw new Error("Admission did not start the run");
  return { held, accepted };
}

/**
 * The key rows a task recorded.
 * @param taskId - The task.
 * @returns Its `key_id`.
 */
async function keyIdOf(taskId: string): Promise<string | null> {
  const [row] = await pg<{ key_id: string | null }[]>`SELECT key_id FROM tasks WHERE id=${taskId}`;
  if (!row) throw new Error("Task missing");
  return row.key_id;
}

describe.each([
  { tool: "video.remove-bg" as const, model: REMOVER, modelCredits: REMOVER_CREDITS },
  { tool: "video.expand" as const, model: VACE, modelCredits: VACE_CREDITS },
])("$tool on the payer's key (§12.4)", ({ tool, model, modelCredits }) => {
  it("quotes only our part with ownKey, and on our keys quotes the model step too", async () => {
    const f = await seed();
    const ours = await quoteMiniToolExecution(request(f, tool), f.userId);
    expect(ours.ownKey).toBe(false);
    await payerKey(f, model);
    const payers = await quoteMiniToolExecution(request(f, tool), f.userId);
    expect(payers.ownKey).toBe(true);
    expect(ours.credits - payers.credits).toBe(modelCredits);
    // A planned run's container part always remains (its minimum, execution-admission.service.ts:112-114).
    expect(payers.credits).toBeGreaterThanOrEqual(5);
  });

  it("holds exactly the quote, records the key row on the task and freezes the payer's route", async () => {
    const f = await seed();
    const keyId = await payerKey(f, model);
    const body = request(f, tool);
    const quote = await quoteMiniToolExecution(body, f.userId);
    const { held, accepted } = await admit(f, body);
    expect(held).toBe(quote.credits);
    expect(accepted.credits).toBe(quote.credits);
    expect(await keyIdOf(body.run_id)).toBe(keyId);
    expect((accepted as unknown as { route: unknown }).route).toEqual({ mode: "upstream", upstream: "wavespeed" });
  });

  it("holds the model step and records no key row on our keys", async () => {
    const f = await seed();
    const body = request(f, tool);
    const quote = await quoteMiniToolExecution(body, f.userId);
    const { held } = await admit(f, body);
    expect(held).toBe(quote.credits);
    expect(await keyIdOf(body.run_id)).toBeNull();
  });

  it("admits a payer with a key on a deployment that has no WaveSpeed key", async () => {
    deploy();
    const f = await seed();
    await payerKey(f, model);
    const body = request(f, tool);
    const quote = await quoteMiniToolExecution(body, f.userId);
    expect(quote.ownKey).toBe(true);
    const { held } = await admit(f, body);
    expect(held).toBe(quote.credits);
  });

  it("answers 503 before any task when neither the deployment nor the payer has a key", async () => {
    deploy();
    const f = await seed();
    const body = request(f, tool);
    await expect(quoteMiniToolExecution(body, f.userId)).rejects.toMatchObject({ statusCode: 503 });
    await expect(acceptMiniToolExecution(body, f.userId, async () => "pending", async () => undefined)).rejects.toMatchObject({ statusCode: 503 });
    const [row] = await pg<{ n: number }[]>`SELECT count(*)::int AS n FROM tasks WHERE id=${body.run_id}`;
    expect(row!.n).toBe(0);
  });
});

describe("the tracked_mask analysis on the payer's key (§12.4)", () => {
  it("quotes the SAM3 segments only on our keys, and holds exactly its quote with the key row on the task", async () => {
    const f = await seed();
    const ours = await miniToolAnalysisService.quote(trackingRequest(f), f.userId);
    expect(ours.ownKey).toBe(false);
    const keyId = await payerKey(f, SAM3);
    const body = trackingRequest(f);
    const payers = await miniToolAnalysisService.quote(body, f.userId);
    expect(payers.ownKey).toBe(true);
    expect(payers.credits).toBeLessThan(ours.credits);
    let held: number | null = null;
    await miniToolAnalysisService.accept(body, f.userId, async () => "pending", async (_taskId, credits) => { held = credits; });
    expect(held).toBe(payers.credits);
    expect(await keyIdOf(body.analysisRunId)).toBe(keyId);
  });

  it("admits a payer with a SAM3 key on a deployment that has no WaveSpeed key, and answers 503 when neither has one", async () => {
    deploy();
    const f = await seed();
    await expect(miniToolAnalysisService.quote(trackingRequest(f), f.userId)).rejects.toMatchObject({ statusCode: 503 });
    await payerKey(f, SAM3);
    expect((await miniToolAnalysisService.quote(trackingRequest(f), f.userId)).ownKey).toBe(true);
  });
});

describe("quote == hold == our part under any keys (§12.7 性质测试)", () => {
  it("for every combination of deployment and payer keys on a removal", async () => {
    const base = await seed();
    // Our part alone, measured once on the payer's key with the deployment's key present.
    await payerKey(base, REMOVER);
    const containerPart = (await quoteMiniToolExecution(request(base, "video.remove-bg"), base.userId)).credits;
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.boolean(), async (deploymentKey, payersKey) => {
      if (deploymentKey) deploy("WAVESPEED_API_KEY"); else deploy();
      const f = await seed();
      const keyId = payersKey ? await payerKey(f, REMOVER) : null;
      const body = request(f, "video.remove-bg");
      if (!deploymentKey && !payersKey) {
        await expect(quoteMiniToolExecution(body, f.userId)).rejects.toMatchObject({ statusCode: 503 });
        return;
      }
      const quote = await quoteMiniToolExecution(body, f.userId);
      const { held, accepted } = await admit(f, body);
      expect(quote).toEqual({ credits: containerPart + (payersKey ? 0 : REMOVER_CREDITS), ownKey: payersKey });
      expect(held).toBe(quote.credits);
      expect(accepted.credits).toBe(quote.credits);
      expect(await keyIdOf(body.run_id)).toBe(keyId);
    }), { numRuns: 8 });
  });
});
