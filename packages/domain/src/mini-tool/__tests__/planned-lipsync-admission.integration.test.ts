// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Lip-sync admission and quote in domain (inner#2047 execution design §13.4 受理与报价 and 两个模型的付款人 key rows, §13.8
 * domain row; §9.3; §12.4 账号自己的 key row; restore DD domain rows lipSyncModel, lipSyncPeople, lipSyncTimeline and
 * prepareLipSync):
 *
 * - The request names exactly one `people` analysis ref, and every dialogue row's person belongs to that analysis run.
 * - `max_people` and `max_dialogues` from `config/mini-tools.yaml`, and the selected model from its offered list, are
 *   checked before anything is read; each refusal is a 400 the user can read, with no task.
 * - The result duration is checked against the lip-sync model's seconds, the used source range against the tracker's,
 *   both read from provider rejects through `modelSecondsRange` (§11.5), never from `config/mini-tools.yaml`.
 * - The quote is one lip-sync model call per person, one SAM3 call per person per tracking segment and the container
 *   work; each model's call goes out on that model's own keys: the plan freezes, per model, the key row and the route
 *   `miniToolRunRoute` gives on those keys, and the hold is the sum of each model's part our keys pay
 *   (`oursOf` per model), never a part the payer's key pays.
 *
 * Real PostgreSQL, the shipped `config/mini-tools.yaml` and provider configuration (the lip-sync model's seconds and, in
 * one case, the tracker's are set per case in provider rejects), the deployment's WaveSpeed key and sealed account keys
 * saved as the settings route saves them. The ingest snapshot of the selected version is faked as in
 * planned-video-payer-keys.integration.test.ts; nothing reaches an upstream.
 */
import crypto from "node:crypto";
import fc from "fast-check";
import { z } from "zod";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type * as shared from "@breatic/shared";
import { t } from "@breatic/shared";
import {
  accountModelUpstreamsRepo, accountProviderKeysRepo, createPgClient, getMiniToolsConfig, getStorageAdapter, initCore, loadLocales, sealProviderKey,
} from "@breatic/core";
import { createProvider } from "@breatic/provider";
import { fingerprintMiniToolAnalysisInput, projectMiniToolAnalysisInput, type MiniToolPlannedRequest } from "@breatic/shared/mini-tools";
import {
  acceptMiniToolExecution, applyMediaRead, initProvider, quoteMiniToolExecution, readProviderConfig, type AcceptedMiniToolExecution,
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
/** The one lip-sync model (inner#2403) and the tracker the run calls per person and segment. */
const SYNC = "sync-lipsync-3";
const SAM3 = "sam3-video-rle";
/** A lip-sync model the panel once offered (inner#2403); an old draft may still name it. */
const RETIRED_PICK = "veed-lipsync";
/** The presented source (presentation-fixtures): 1011 frames at 200 fps, 960×540, display duration 5.055 s. */
const MEDIA = { width: 960, height: 540, duration: 5.055, mimeType: "video/mp4" };
/** The people detector profile config/mini-tools.yaml freezes for a people analysis (restore DD config row). */
const ACCEPTED_AT = "2026-11-30T08:00:00.123456Z";
const FACE_BOXES = [{ x: 0.1, y: 0.2, width: 0.2, height: 0.3 }, { x: 0.6, y: 0.2, width: 0.2, height: 0.3 }, { x: 0.4, y: 0.5, width: 0.15, height: 0.2 }];

type SyncMode = "cut_off" | "silence" | "loop" | "bounce" | "remap";
interface Row { dialogueId: string; personId: string; analysisRunId: string; audioInputId: string; startTime: number }
interface Body {
  tool: "video.lip-sync"; project_id: string; space_id: string; run_id: string;
  draft: {
    version: 1; draftId: string; revision: string;
    source: { nodeId: string; canonicalURL: string; mediaInfo: typeof MEDIA };
    inputs: { inputId: string; url: string; mediaInfo: { duration: number; mimeType: string } }[];
    params: { anchor: { frameIndex: number }; dialogues: Row[]; syncMode: SyncMode; modelId: string };
  };
  analysis_refs: { version: 1; draftId: string; analysisRunId: string; inputFingerprint: string; toolId: "video.lip-sync"; kind: "people" }[];
  presentation_ref: PresentedSource["presentationRef"];
  outputs: { outputIndex: number; nodeId: string; recipe: { kind: "lip-sync" } }[];
}
interface Analysis { analysisRunId: string; inputFingerprint: string; people: string[] }
interface Fixture { userId: string; studioId: string; projectId: string; body: Body; analysis: Analysis; audios: string[]; seedPeople: (count: number) => Promise<Analysis> }
/** What the lip-sync execution block of `config/mini-tools.yaml` holds that these cases read (§13.4 配置 row). */
interface LipSyncSettings { model: { name: string }; max_people: number; max_dialogues: number; tracking: { model: string } }
/** A model's frozen payer key row and route (§13.4 两个模型的付款人 key row). */
interface FrozenModelKeys { keyId: string | null; route: { mode: string; upstream?: string } }
/** A reject of provider configuration, as config/provider/media/*.yaml writes it. */
interface SecondsReject { when: string; limit: { field: string; measure: "seconds"; min?: number; max?: number }; reason: string; source: string }

let pg: ReturnType<typeof createPgClient>;
let publicUrl: (key: string) => string;
/** The deployment's own keys, by the variable each upstream reads. */
const deployed = new Set<string>();

/**
 * Seconds rejects for one model, as provider configuration states a vendor's limits (§11.5).
 * @param range - The shortest and the longest length; either may be absent.
 * @param range.min - The shortest.
 * @param range.max - The longest.
 * @returns The rejects.
 */
function secondsRejects(range: { min?: number; max?: number }): SecondsReject[] {
  return [
    ...(range.max === undefined ? [] : [{ when: `get_duration(video) > ${range.max}`, limit: { field: "video", measure: "seconds" as const, max: range.max },
      reason: "fixture: the vendor's longest input", source: "https://example.test/longest" }]),
    ...(range.min === undefined ? [] : [{ when: `get_duration(video) < ${range.min}`, limit: { field: "video", measure: "seconds" as const, min: range.min },
      reason: "fixture: the vendor's shortest input", source: "https://example.test/shortest" }]),
  ];
}

/**
 * This process's core, provider and catalog with these deployment keys, bring-your-own-key on, and these models' seconds
 * rejects in place of the shipped ones.
 * @param envNames - The variables the deployment has a key in.
 * @param rejects - Per model, the rejects to use; null removes every reject of that model.
 */
function deploy(envNames: string[], rejects: Record<string, SecondsReject[] | null> = { [SYNC]: secondsRejects({ min: 1, max: 300 }) }): void {
  initCore({ ...process.env, PAYMENT_ENABLED: "false", CREDIT_MULTIPLIER: "1", UPLOAD_BASE_URL: "https://assets.example.test",
    BYOK_ENABLED: "true", PROVIDER_KEY_SECRET_ID: "t1", PROVIDER_KEY_SECRETS: JSON.stringify({ t1: SECRET.toString("hex") }) });
  deployed.clear();
  for (const name of envNames) deployed.add(name);
  const config = readProviderConfig();
  for (const [model, list] of Object.entries(rejects)) {
    const entry = config.media.models[model] as { rejects?: unknown[] } | undefined;
    if (entry === undefined) throw new Error(`The provider configuration has no ${model}`);
    if (list === null) delete entry.rejects; else entry.rejects = list;
  }
  initProvider(createProvider({ config, keyOf: (name: string) => (deployed.has(name) ? "deployment-suite-key" : undefined), llmMaxRetries: 0, cleanText: (text: string) => text }));
  resetModelCatalog();
}

/**
 * The lip-sync execution of the deployment's configuration (§13.4 配置 row; restore DD config rows).
 * @returns The settings.
 * @throws {Error} When the deployment offers no lip-sync.
 */
function lipSyncSettings(): LipSyncSettings {
  const settings = Reflect.get(getMiniToolsConfig().executions, "video.lip-sync") as LipSyncSettings | undefined;
  if (settings === undefined) throw new Error("config/mini-tools.yaml offers no video.lip-sync execution");
  return settings;
}

beforeAll(async () => {
  deploy(["WAVESPEED_API_KEY"]);
  loadLocales();
  pg = createPgClient(inject("DATABASE_URL"), { name: "planned-lipsync-admission", max: 6 });
  const storage = await getStorageAdapter();
  publicUrl = storage.publicUrl.bind(storage);
});
beforeEach(() => { deploy(["WAVESPEED_API_KEY"]); });
afterAll(async () => { await pg.end(); initCore(process.env); resetModelCatalog(); });

/**
 * Persist a completed people analysis of the source on the request's tool input, as the analysis service stores one.
 * @param f - The owner, the request and the registered source.
 * @param f.userId - The owner.
 * @param f.body - The request.
 * @param f.binding - The source's registration.
 * @param f.sourceKey - Its storage key.
 * @param f.presented - Its selected tool input.
 * @param count - How many people the detector found.
 * @returns The analysis run, its input fingerprint and its people's ids.
 */
async function seedPeople(f: { userId: string; body: Body; binding: Record<string, unknown>; sourceKey: string; presented: PresentedSource }, count: number): Promise<Analysis> {
  const { draft, space_id: spaceId, project_id: projectId } = f.body;
  const analysisRunId = crypto.randomUUID(); const revision = crypto.randomUUID();
  const profile = (Reflect.get(getMiniToolsConfig().analyses, "people") as { profile: unknown } | undefined)?.profile;
  const analysisInput = projectMiniToolAnalysisInput({ kind: "people", source: draft.source, params: { anchor: draft.params.anchor }, profile });
  const inputFingerprint = await fingerprintMiniToolAnalysisInput(analysisInput);
  const people = FACE_BOXES.slice(0, count).map((faceBox, index) => ({ personId: `person:${analysisRunId}:${index}`, faceBox, artifactRefs: [] }));
  const identity = { schemaVersion: 1, draftId: draft.draftId, revision, kind: "people", analysisRunId, acceptedAt: ACCEPTED_AT, binding: f.binding, analysisInput, inputFingerprint };
  const record = { ...identity, status: "completed", result: { ...identity, anchor: draft.params.anchor, people }, error: null, usage: [], artifactUnavailable: false };
  const analysis = { schemaVersion: 1, analysisRunId, projectId, spaceId, hostNodeId: draft.source.nodeId, draftId: draft.draftId, revision,
    kind: "people", source: draft.source, binding: f.binding, analysisInput, inputFingerprint, presentationRef: f.presented.presentationRef,
    presentations: { source: f.presented.bundle }, versionIds: { source: f.presented.versionId }, chargeTo: "platform" };
  const params = { analysis, requestFingerprint: crypto.randomBytes(32).toString("hex"), sourceKey: f.sourceKey, credits: 0 };
  await pg`INSERT INTO tasks (id,user_id,project_id,space_id,task_type,mode,source,status,params,result,created_at)
    VALUES (${analysisRunId},${f.userId},${projectId},${spaceId},'mini_tool_analysis','append','mini_tool','completed',
      ${pg.json(z.json().parse(params))},${pg.json(z.json().parse({ analysis: record }))},${ACCEPTED_AT}::text::timestamptz)`;
  return { analysisRunId, inputFingerprint, people: people.map((person) => person.personId) };
}

/**
 * A Studio admin who owns a project, a registered source with its selected version, registered audio inputs of these
 * durations and a completed people analysis of three people at this anchor; the request names that analysis and has
 * no dialogue rows yet.
 * @param audio - Each audio input's registered duration in seconds.
 * @param anchorFrame - The people analysis's anchor, a grid frame.
 * @returns The fixture.
 */
async function seed(audio: number[] = [4, 4], anchorFrame = 0): Promise<Fixture> {
  const { userId, studioId, projectId } = await seedStudioFixture(pg, "lipsync-admission");
  await pg`INSERT INTO project_members (project_id,user_id,role) VALUES (${projectId},${userId},'owner')`;
  const sourceId = crypto.randomUUID(); const hash = crypto.randomBytes(32).toString("hex");
  const sourceKey = `video/lipsync-admission/${sourceId}.mp4`; const sourceURL = publicUrl(sourceKey);
  await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,width,height,duration_seconds)
    VALUES (${sourceId},${studioId},${hash},${sourceKey},${sourceURL},4096,'video/mp4','video','upload',${userId},960,540,5.055)`;
  const presented = await presentedSource(hash, sourceKey, publicUrl);
  outside.snapshots.set(sourceKey, presented.snapshot);
  const inputs: Body["draft"]["inputs"] = [];
  for (const registered of audio) {
    const assetId = crypto.randomUUID(); const key = `audio/lipsync-admission/${assetId}.mp3`;
    await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,duration_seconds)
      VALUES (${assetId},${studioId},${crypto.randomBytes(32).toString("hex")},${key},${publicUrl(key)},2048,'audio/mpeg','audio','upload',${userId},${registered})`;
    // The client claims another length; admission reads the registered one (restore DD lipSyncDialogues row).
    inputs.push({ inputId: crypto.randomUUID(), url: publicUrl(key), mediaInfo: { duration: registered + 9, mimeType: "audio/mpeg" } });
  }
  const body: Body = { tool: "video.lip-sync", project_id: projectId, space_id: crypto.randomUUID(), run_id: crypto.randomUUID(),
    draft: { version: 1, draftId: crypto.randomUUID(), revision: crypto.randomUUID(), source: { nodeId: crypto.randomUUID(), canonicalURL: sourceURL, mediaInfo: MEDIA },
      inputs, params: { anchor: { frameIndex: anchorFrame }, dialogues: [], syncMode: "cut_off", modelId: SYNC } },
    analysis_refs: [], presentation_ref: presented.presentationRef, outputs: [{ outputIndex: 0, nodeId: crypto.randomUUID(), recipe: { kind: "lip-sync" } }] };
  const binding = { assetId: sourceId, contentHash: hash, canonicalURL: sourceURL, kind: "video", mediaInfo: MEDIA };
  const seedPeopleHere = (count: number): Promise<Analysis> => seedPeople({ userId, body, binding, sourceKey, presented }, count);
  const analysis = await seedPeopleHere(3);
  body.analysis_refs = [refTo(body, analysis)];
  return { userId, studioId, projectId, body, analysis, audios: inputs.map((input) => input.inputId), seedPeople: seedPeopleHere };
}

/**
 * The request's reference to a people analysis.
 * @param body - The request.
 * @param analysis - The analysis.
 * @returns The reference.
 */
function refTo(body: Body, analysis: Analysis): Body["analysis_refs"][number] {
  return { version: 1, draftId: body.draft.draftId, analysisRunId: analysis.analysisRunId, inputFingerprint: analysis.inputFingerprint, toolId: "video.lip-sync", kind: "people" };
}

/**
 * Set the request's dialogue rows on the fixture's analysis.
 * @param f - The fixture.
 * @param rows - Each row as [person index, audio index, start time in seconds].
 */
function speak(f: Fixture, rows: [number, number, number][]): void {
  f.body.draft.params.dialogues = rows.map(([person, audio, startTime]) => ({ dialogueId: crypto.randomUUID(), personId: f.analysis.people[person]!,
    analysisRunId: f.analysis.analysisRunId, audioInputId: f.audios[audio]!, startTime }));
}

/**
 * A copy of the request on a fresh run id and fresh destinations.
 * @param body - The request.
 * @returns The copy.
 */
function fresh(body: Body): Body {
  const copy = structuredClone(body);
  copy.run_id = crypto.randomUUID();
  copy.outputs = copy.outputs.map((output) => ({ ...output, nodeId: crypto.randomUUID() }));
  return copy;
}

/**
 * Admit a request with a hold that records what it is asked to hold.
 * @param f - The fixture.
 * @param body - The request.
 * @returns What was held (null when nothing was) and the frozen plan.
 */
async function admit(f: Fixture, body: Body = f.body): Promise<{ held: number | null; accepted: AcceptedMiniToolExecution }> {
  let held: number | null = null; let accepted: AcceptedMiniToolExecution | undefined;
  await acceptMiniToolExecution(body, f.userId, async (plan) => { accepted = plan; return "pending"; }, async (_taskId, credits) => { held = credits; });
  if (accepted === undefined) throw new Error("Admission did not start the run");
  return { held, accepted };
}

/**
 * The quote of a request.
 * @param f - The fixture.
 * @param body - The request.
 * @returns The credits we hold and whether an account key pays.
 */
async function quote(f: Fixture, body: Body = f.body): Promise<{ credits: number; ownKey: boolean }> {
  return quoteMiniToolExecution(body, f.userId);
}

/**
 * Refuse a request: the error admission throws, and no task row left behind.
 * @param f - The fixture.
 * @param body - The request.
 * @returns The error.
 */
async function refusal(f: Fixture, body: Body = f.body): Promise<unknown> {
  const error: unknown = await acceptMiniToolExecution(body as unknown as MiniToolPlannedRequest, f.userId, async () => "pending", async () => undefined)
    .then(() => null, (reason: unknown) => reason);
  expect(error).not.toBeNull();
  const [row] = await pg<{ n: number }[]>`SELECT count(*)::int AS n FROM tasks WHERE id=${body.run_id}`;
  expect(row!.n).toBe(0);
  return error;
}

/**
 * Give the Studio's payer a key on an upstream and point these models at it, as the settings route saves them.
 * @param f - The fixture.
 * @param upstream - The key's upstream.
 * @param models - The models the payer points at that upstream.
 * @returns The key row's id.
 */
async function payerKey(f: Fixture, upstream: "wavespeed", ...models: string[]): Promise<string> {
  const saved = await accountProviderKeysRepo.saveKey({ userId: f.userId, upstream, ciphertext: sealProviderKey(`${upstream}-account-key-never-stored`, RING), displayHint: `${upstream}…1234` });
  for (const model of models) await accountModelUpstreamsRepo.setModelUpstream(f.userId, model, upstream);
  return saved.id;
}

/**
 * The per-model key rows and routes a plan freezes (§13.4: "计划按模型冻结 keyId + 路由一对"). The field holding them is
 * not named by the design, so this finds the one record in the plan keyed by both model names whose values each carry a
 * `keyId` and a `route`.
 * @param plan - The frozen plan.
 * @returns The pairs by model, or undefined when the plan holds none.
 */
function frozenModelKeys(plan: unknown): Record<string, FrozenModelKeys> | undefined {
  /**
   * Whether a value is one model's frozen pair.
   * @param value - The value.
   * @returns True for `{ keyId, route }`.
   */
  const isPair = (value: unknown): boolean => typeof value === "object" && value !== null && "keyId" in value && "route" in value;
  const queue: unknown[] = [plan];
  while (queue.length > 0) {
    const value = queue.shift();
    if (typeof value !== "object" || value === null) continue;
    const record = value as Record<string, unknown>;
    if (isPair(record[SYNC]) && isPair(record[SAM3])) return record as Record<string, FrozenModelKeys>;
    queue.push(...Object.values(record));
  }
  return undefined;
}

describe("lip-sync admission checks (§13.4 受理与报价 row)", () => {
  it("LS01 admits a valid two-person run on the configured model, also when an old draft names another model", async () => {
    const f = await seed();
    speak(f, [[0, 0, 0], [1, 1, 0]]);
    await admit(f, fresh(f.body));
    expect(lipSyncSettings().model.name).toBe(SYNC);
    // inner#2403: a draft saved while the panel offered a model picker still runs, on sync-lipsync-3.
    f.body.draft.params.modelId = RETIRED_PICK;
    const { accepted } = await admit(f, fresh(f.body));
    const pairs = frozenModelKeys(accepted);
    expect(pairs?.[SYNC]).toBeDefined();
    expect(pairs?.[RETIRED_PICK]).toBeUndefined();
  });

  it("LS02 refuses more dialogue rows than max_dialogues and admits exactly max_dialogues", async () => {
    // One 0.5 s audio spoken back to back: 8 rows end at 4 s, inside the 5.055 s video.
    const f = await seed([0.5]);
    const { max_dialogues: max } = lipSyncSettings();
    expect(max).toBe(8);
    speak(f, Array.from({ length: max }, (_unused, k): [number, number, number] => [0, 0, k * 0.5]));
    await admit(f, fresh(f.body));
    speak(f, Array.from({ length: max + 1 }, (_unused, k): [number, number, number] => [0, 0, k * 0.5]));
    expect(await refusal(f)).toMatchObject({ statusCode: 400, message: t("server.mini_tool.lipSyncTooManyDialogues", { max }) });
  });

  it("LS03 refuses more people than max_people and admits exactly max_people", async () => {
    const f = await seed([4, 4, 4]);
    const { max_people: max } = lipSyncSettings();
    expect(max).toBe(2);
    speak(f, [[0, 0, 0], [1, 1, 0]]);
    await admit(f, fresh(f.body));
    speak(f, [[0, 0, 0], [1, 1, 0], [2, 2, 0]]);
    expect(await refusal(f)).toMatchObject({ statusCode: 400, message: t("server.mini_tool.lipSyncTooManyPeople", { max }) });
  });

  it("LS04 refuses a request that names no people analysis or two of them, and admits the one with exactly one", async () => {
    const f = await seed();
    speak(f, [[0, 0, 0]]);
    await admit(f, fresh(f.body));
    const none = fresh(f.body); none.analysis_refs = [];
    await refusal(f, none);
    const other = await f.seedPeople(3);
    const two = fresh(f.body); two.analysis_refs = [...two.analysis_refs, refTo(two, other)];
    await refusal(f, two);
  });

  it("LS05 refuses a row whose person is not one of the referenced analysis run's people", async () => {
    const f = await seed();
    speak(f, [[0, 0, 0]]);
    await admit(f, fresh(f.body));
    const other = await f.seedPeople(3);
    // A person of another analysis run, under that run's id.
    const foreignRun = fresh(f.body);
    foreignRun.draft.params.dialogues[0] = { ...foreignRun.draft.params.dialogues[0]!, personId: other.people[0]!, analysisRunId: other.analysisRunId };
    expect(await refusal(f, foreignRun)).toMatchObject({ statusCode: 400, message: t("server.mini_tool.lipSyncPeopleStale") });
    // Another run's person named under this run's id.
    const foreignPerson = fresh(f.body);
    foreignPerson.draft.params.dialogues[0] = { ...foreignPerson.draft.params.dialogues[0]!, personId: other.people[0]! };
    expect(await refusal(f, foreignPerson)).toMatchObject({ statusCode: 400, message: t("server.mini_tool.lipSyncPeopleStale") });
  });

  // inner#2047: the draft's anchor sets the used range (lipSyncTimeline) and the people analysis's anchor cuts the tracking
  // clips (prepareLipSync); one anchor must feed both, so a draft anchored elsewhere than its people analysis is stale, as
  // erase refuses a draft whose anchor differs from its tracking (erase-expand-admission.ts), never a 500.
  it("LS07 refuses an audio whose length was never read, and admits it once a late read fills it (inner#2379)", async () => {
    const f = await seed([4]); speak(f, [[0, 0, 0]]);
    const { url } = f.body.draft.inputs[0]!;
    // As registration files an audio-only mp4 no read of which succeeded.
    await pg`UPDATE studio_assets SET kind='video', mime_type='video/mp4', duration_seconds=NULL, media_read_attempts=5 WHERE file_url=${url}`;
    await expect(quote(f)).rejects.toThrow(t("server.mini_tool.foreignSource"));

    const storageKey = (await getStorageAdapter()).keyFromUrl(url)!;
    await applyMediaRead({ storageKey, contentType: "audio/mp4", media: { width: null, height: null, durationSeconds: 4 }, cover: null });

    await expect(quote(f)).resolves.toBeDefined();
  });

  it("LS06 refuses as stale a draft whose anchor is not its people analysis's anchor", async () => {
    // People identified on frame 900 (4.5 s of the 200 fps grid); 4 s of cut_off dialogue uses frames [0, 800).
    const f = await seed([4, 4], 900);
    speak(f, [[0, 0, 0]]);
    await admit(f, fresh(f.body));
    // The draft anchored on frame 0: the used range [0, 800) no longer reaches the analysis's anchor.
    const before = fresh(f.body); before.draft.params.anchor = { frameIndex: 0 };
    expect(await refusal(f, before)).toMatchObject({ statusCode: 400, message: t("server.mini_tool.lipSyncPeopleStale") });
    // The draft anchored on another frame inside the used range.
    const inside = fresh(f.body); inside.draft.params.anchor = { frameIndex: 80 };
    expect(await refusal(f, inside)).toMatchObject({ statusCode: 400, message: t("server.mini_tool.lipSyncPeopleStale") });
  });
});

describe("lip-sync seconds come from provider rejects (§13.3 时长上下限 row; §11.5)", () => {
  it("LR01 refuses a 4 s result outside the lip-sync model's rejects range, with that range, and admits it inside", async () => {
    deploy(["WAVESPEED_API_KEY"], { [SYNC]: secondsRejects({ min: 2, max: 3 }) });
    const f = await seed();
    speak(f, [[0, 0, 0]]);
    expect(await refusal(f)).toMatchObject({ statusCode: 400, message: t("server.mini_tool.lipSyncDurationOutOfRange", { min: 2, max: 3 }) });
    deploy(["WAVESPEED_API_KEY"], { [SYNC]: secondsRejects({ min: 2, max: 5 }) });
    await admit(f, fresh(f.body));
    deploy(["WAVESPEED_API_KEY"], { [SYNC]: secondsRejects({ min: 5, max: 300 }) });
    expect(await refusal(f, fresh(f.body))).toMatchObject({ statusCode: 400, message: t("server.mini_tool.lipSyncDurationOutOfRange", { min: 5, max: 300 }) });
  });

  // Design §13.3 duration limits row (user 2026-12-02): a model whose vendor states no length limit is not limited here;
  // the vendor's own error reaches the user.
  it("LR02 admits a lip-sync model whose rejects state no length limit", async () => {
    deploy(["WAVESPEED_API_KEY"], { [SYNC]: null });
    const f = await seed();
    speak(f, [[0, 0, 0]]);
    await admit(f);
  });

  it("LR03 refuses a used source range longer than the tracker's rejects allow, with the tracker's range", async () => {
    deploy(["WAVESPEED_API_KEY"], { [SYNC]: secondsRejects({ min: 1, max: 300 }), [SAM3]: secondsRejects({ max: 3 }) });
    const f = await seed();
    speak(f, [[0, 0, 0]]);
    expect(await refusal(f)).toMatchObject({ statusCode: 400, message: t("server.mini_tool.lipSyncTrackingOutOfRange", { min: 0, max: 3 }) });
  });
});

/**
 * The credits one model's calls add to a run's quote: the quote on our keys less the quote with the payer's WaveSpeed key
 * paying that model alone; container work and the other model are on the same keys in both, so only that model's part
 * is left.
 * @param model - The model the payer's key pays.
 * @param rows - The dialogue rows.
 * @param anchorFrame - The people analysis's anchor.
 * @returns The credits.
 */
async function partOf(model: string, rows: [number, number, number][], anchorFrame = 0): Promise<number> {
  const ours = await seed([4, 4], anchorFrame); speak(ours, rows);
  const theirs = await seed([4, 4], anchorFrame); speak(theirs, rows);
  await payerKey(theirs, "wavespeed", model);
  return (await quote(ours)).credits - (await quote(theirs)).credits;
}

describe("the lip-sync quote (§13.4 受理与报价 row; §9.3)", () => {
  it("LQ01 prices one SAM3 call per person per tracking segment: 4 s forward from frame 0, two 3 s minimum calls from an anchor inside", async () => {
    // SAM3 on WaveSpeed: max(3, ceil(seconds)) × 0.01 USD at multiplier 1. The used range is the 4 s result (800 frames).
    expect(await partOf(SAM3, [[0, 0, 0]])).toBe(4);
    expect(await partOf(SAM3, [[0, 0, 0], [1, 1, 0]])).toBe(8);
    // Anchor at frame 400 (2 s): forward [400, 800) is 2 s and reverse [0, 401) is 2.005 s, each billed its 3 s minimum.
    expect(await partOf(SAM3, [[0, 0, 0]], 400)).toBe(6);
    expect(await partOf(SAM3, [[0, 0, 0], [1, 1, 0]], 400)).toBe(12);
  });

  it("LQ02 prices one lip-sync model call per person", async () => {
    const one = await partOf(SYNC, [[0, 0, 0]]);
    expect(one).toBeGreaterThan(0);
    expect(await partOf(SYNC, [[0, 0, 0], [1, 1, 0]])).toBe(2 * one);
  });
});

describe("each model's calls go out on that model's own keys (§13.4 两个模型的付款人 key row)", () => {
  it("LK01 freezes the payer's WaveSpeed key and route for the lip-sync model the payer points at it and our WaveSpeed route for SAM3, holding only SAM3 and the container work", async () => {
    const f = await seed();
    speak(f, [[0, 0, 0]]);
    const ours = await quote(f, fresh(f.body));
    const syncKey = await payerKey(f, "wavespeed", SYNC);
    const body = fresh(f.body);
    const quoted = await quote(f, body);
    const { held, accepted } = await admit(f, body);
    const pairs = frozenModelKeys(accepted);
    expect(pairs?.[SYNC]).toEqual({ keyId: syncKey, route: { mode: "upstream", upstream: "wavespeed" } });
    expect(pairs?.[SAM3]).toEqual({ keyId: null, route: { mode: "upstream", upstream: getMiniToolsConfig().model_upstream } });
    const syncOnWavespeed = await partOf(SYNC, [[0, 0, 0]]);
    expect(quoted.credits).toBe(ours.credits - syncOnWavespeed);
    expect(held).toBe(quoted.credits);
    expect(accepted.credits).toBe(quoted.credits);
  });

  it("LK02 freezes the payer's WaveSpeed key for SAM3 and our route for the lip-sync model when the payer points only SAM3 at its key", async () => {
    const f = await seed();
    speak(f, [[0, 0, 0]]);
    const wavespeedKey = await payerKey(f, "wavespeed", SAM3);
    const { accepted } = await admit(f, fresh(f.body));
    const pairs = frozenModelKeys(accepted);
    expect(pairs?.[SAM3]).toEqual({ keyId: wavespeedKey, route: { mode: "upstream", upstream: "wavespeed" } });
    expect(pairs?.[SYNC]).toEqual({ keyId: null, route: { mode: "upstream", upstream: getMiniToolsConfig().model_upstream } });
  });

  // TDD-MANDATE critical path (credit hold, AI tool call): for every combination of who pays each model, the hold is the
  // container work plus exactly the parts our keys pay; a model on the payer's key never adds to it, one on ours always does.
  it("LK03 the hold is the sum of each model's part our keys pay, under any combination of payer keys (fast-check)", async () => {
    const rows: [number, number, number][] = [[0, 0, 0], [1, 1, 0]];
    const sam = await partOf(SAM3, rows);
    const sync = await partOf(SYNC, rows);
    expect(sam).toBeGreaterThan(0);
    expect(sync).toBeGreaterThan(0);
    const all = await seed(); speak(all, rows);
    const oursAll = (await quote(all)).credits;
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.constantFrom<"none" | "wavespeed">("none", "wavespeed"), async (samByPayer, syncPayer) => {
      deploy(["WAVESPEED_API_KEY"]);
      const f = await seed(); speak(f, rows);
      const samKey = samByPayer ? await payerKey(f, "wavespeed", SAM3) : null;
      const syncKey = syncPayer === "none" ? null : syncPayer === "wavespeed" && samKey !== null
        ? (await accountModelUpstreamsRepo.setModelUpstream(f.userId, SYNC, "wavespeed"), samKey)
        : await payerKey(f, syncPayer, SYNC);
      const body = fresh(f.body);
      const quoted = await quote(f, body);
      const { held, accepted } = await admit(f, body);
      const expected = oursAll - (samByPayer ? sam : 0) - (syncPayer === "none" ? 0 : sync);
      expect(quoted.credits).toBe(expected);
      expect(held).toBe(expected);
      expect(accepted.credits).toBe(expected);
      // The container work always stays held.
      expect(expected).toBeGreaterThan(0);
      const pairs = frozenModelKeys(accepted);
      expect(pairs?.[SAM3]?.keyId).toBe(samKey);
      expect(pairs?.[SYNC]?.keyId).toBe(syncKey);
    }), { numRuns: 6 });
  });
});
