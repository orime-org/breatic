// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the pull loop writes for a planned tool's model step whose returned link an ft_ instance pulled (inner#2048; ingest
 * completion design 4.15, state table F15). The `fetch_finished` message carries `stepOutput: { kind, taskId, stepId }`;
 * `recordModelStepOutput` writes it under the task row lock, and it is also what a pickup calls with the instance's output
 * when it reads a complete ft_ at its final check:
 *
 * - `derived` (an erase result, a VACE window, a SAM3 RLE at `modelStepObjectKey(itemIndex, stepId)`): a done message
 *   records the step done with the object and pins it on the execution; a refused or failed one records the step failed
 *   (`tool_failed`) and retires the object. No `studio_assets` row, no grant, no storage usage ever comes of it.
 * - `staged` (a removal's product, at the key of the grant its generate step opened before the send): a done message passes
 *   `ingestReportRefusal` first; a report it accepts is staged on the step (`removeBgReport`) and the step written done,
 *   registering nothing; one it refuses fails the step `over_cap` or `empty`; a refused or failed message fails it
 *   `tool_failed`. The grant stays unconsumed until the commit point (`registerRemovalOutput`).
 * - Nothing is written when the run is no longer pending or running, when the message's object is not this step's
 *   (`not_its_step`), or when the step already has a result (the first result stands); after the run's end nothing is
 *   pinned, and an object written late is reclaimed through the row the terminal write registered.
 *
 * Real PostgreSQL on the seeded execution of execution-lifecycle-fixtures.ts; the step is opened, sent and returned through
 * the domain's own entries (model-step-fixtures.ts). The function is read by name so this file loads before it exists.
 */
import crypto from "node:crypto";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createPgClient, getStorageConfig, initCore, loadLocales } from "@breatic/core";
import * as domain from "@domain/index.js";
import { miniToolExecutionService, openContainerOutputs } from "@domain/index.js";
import { seedExecution, type ExecutionFixture } from "./execution-lifecycle-fixtures.js";
import { endedModelStep } from "./model-step-fixtures.js";

/** What the pull loop hands the function: a fetch_finished message as the shared schema reads it. */
interface StepOutputMessage {
  kind: "fetch_finished";
  waiter: { queue: string; jobId: string };
  objectId: string;
  source: string;
  status: "done" | "refused" | "failed";
  reason?: string;
  report?: Record<string, unknown>;
  stepOutput: { kind: "derived" | "staged"; taskId: string; stepId: string };
}
type RecordModelStepOutput = (message: StepOutputMessage) => Promise<{ outcome: string }>;

let pg: ReturnType<typeof createPgClient>;
beforeAll(() => {
  initCore({ ...process.env, PAYMENT_ENABLED: "false", CREDIT_MULTIPLIER: "1", UPLOAD_BASE_URL: "https://assets.example.test" }); loadLocales();
  pg = createPgClient(inject("DATABASE_URL"), { name: "model-step-output", max: 4 });
});
afterAll(async () => { await pg.end(); initCore(process.env); });

/**
 * The function under test, failing clearly while it does not exist.
 * @returns It.
 */
function recordModelStepOutput(): RecordModelStepOutput {
  const found = (domain as unknown as Record<string, unknown>).recordModelStepOutput;
  expect(found, "@breatic/domain exports recordModelStepOutput").toBeTypeOf("function");
  return found as RecordModelStepOutput;
}

/**
 * The Worker's report on the stored bytes.
 * @param storageKey - Where they were stored.
 * @param contentType - Their type.
 * @param sizeBytes - Their size.
 * @returns The report as the message schema reads it.
 */
function reportOf(storageKey: string, contentType: string, sizeBytes = 2048): Record<string, unknown> {
  const visual = contentType.startsWith("video/");
  return { storageKey, sha256: crypto.randomBytes(32).toString("hex"), sizeBytes, contentType, width: visual ? 960 : null, height: visual ? 540 : null,
    durationSeconds: visual ? 5.055 : null, cover: null, upright: null };
}

/**
 * A fetch_finished message for one step.
 * @param f - The run.
 * @param kind - The landing.
 * @param stepId - The step.
 * @param objectId - The key the instance stored under.
 * @param outcome - Done with a report, or a refusal or failure with its reason.
 * @param contentType - The stored type.
 * @returns The message.
 */
function messageFor(f: ExecutionFixture, kind: "derived" | "staged", stepId: string, objectId: string,
  outcome: { status: "done"; sizeBytes?: number } | { status: "refused" | "failed"; reason: string }, contentType = "video/mp4"): StepOutputMessage {
  const common = { kind: "fetch_finished" as const, waiter: { queue: "tasks", jobId: f.taskId }, objectId, source: `ft_${crypto.randomUUID().replaceAll("-", "")}`,
    stepOutput: { kind, taskId: f.taskId, stepId } };
  return outcome.status === "done" ? { ...common, status: "done", report: reportOf(objectId, contentType, outcome.sizeBytes) }
    : { ...common, status: outcome.status, reason: outcome.reason };
}

/** A step's row as these cases read it. */
interface StepRow { status: string; outcome: string | null; result: Record<string, unknown> | null; error: Record<string, unknown> | null; output: Record<string, unknown> }

/**
 * One step's row.
 * @param stepId - The step.
 * @returns Its status, result and output.
 * @throws {Error} When the step is gone.
 */
async function stepRow(stepId: string): Promise<StepRow> {
  const [row] = await pg<{ status: string; output: Record<string, unknown> }[]>`SELECT status, output FROM task_upstream_steps WHERE id=${stepId}`;
  if (row === undefined) throw new Error("step fixture disappeared");
  const state = row.output.miniToolStep as { result: { outcome: string; result: Record<string, unknown>; error: Record<string, unknown> | null } | null } | undefined;
  return { status: row.status, outcome: state?.result?.outcome ?? null, result: state?.result?.result ?? null, error: state?.result?.error ?? null, output: row.output };
}

/**
 * Give the run its execution pin, as admission does, on the frozen tool input.
 * @param f - The run.
 * @throws {Error} On fixture SQL failure.
 */
async function pinExecution(f: ExecutionFixture): Promise<void> {
  const toolInputId = f.plan.presentationRef.source.toolInputId;
  const [row] = await pg<{ id: string }[]>`INSERT INTO presentation_pins (holder_kind,holder_id,tool_input_id) VALUES ('execution',${f.taskId},${toolInputId}) RETURNING id`;
  await pg`INSERT INTO presentation_pin_objects (pin_id,storage_key) VALUES (${row!.id},${`video/source/${f.taskId}.ledger.json`})`;
}

/**
 * Whether a key is held by a live pin of the run.
 * @param f - The run.
 * @param key - The key.
 * @returns Whether it is pinned.
 */
async function pinned(f: ExecutionFixture, key: string): Promise<boolean> {
  const rows = await pg`SELECT 1 FROM presentation_pin_objects o JOIN presentation_pins p ON p.id=o.pin_id
    WHERE p.holder_kind='execution' AND p.holder_id=${f.taskId} AND p.deleted_at IS NULL AND o.storage_key=${key}`;
  return rows.length > 0;
}

/**
 * Whether a key is queued for derived reclaim.
 * @param key - The key.
 * @returns Whether it is queued.
 */
async function reclaimed(key: string): Promise<boolean> {
  return (await pg`SELECT 1 FROM storage_reclaim_queue WHERE kind='derived' AND storage_key=${key}`).length > 0;
}

/**
 * The asset rows and grants stored under a key: a model step's output never becomes an asset before the commit point.
 * @param key - The key.
 * @returns The counts, and whether a grant under it was consumed or voided.
 */
async function ledgerOf(key: string): Promise<{ assets: number; refs: number; grants: { consumed: boolean; voided: boolean }[] }> {
  const [assets] = await pg<{ n: number }[]>`SELECT count(*)::int AS n FROM studio_assets WHERE storage_key=${key}`;
  const [refs] = await pg<{ n: number }[]>`SELECT count(*)::int AS n FROM project_asset_refs r JOIN studio_assets a ON a.id=r.asset_id WHERE a.storage_key=${key}`;
  const grants = await pg<{ consumed: boolean; voided: boolean }[]>`SELECT consumed_at IS NOT NULL AS consumed, voided_at IS NOT NULL AS voided FROM upload_grants WHERE storage_key=${key}`;
  return { assets: assets!.n, refs: refs!.n, grants: [...grants] };
}

/** A running erase run with its execution pin and one returned generate step, and that step's derived key. */
interface DerivedRun { f: ExecutionFixture; stepId: string; key: string; link: string }

/**
 * Seed a running run whose eraser step returned its link.
 * @returns The run, its step and the step's derived key.
 */
async function derivedRun(): Promise<DerivedRun> {
  const f = await seedExecution(pg, "running");
  await pinExecution(f);
  const { stepId } = await endedModelStep(pg, f, [], 0, "bria-video-eraser-mask");
  return { f, stepId, key: miniToolExecutionService.modelStepObjectKey(0, stepId), link: "https://provider.example.test/out-0.webm" };
}

/**
 * End the run outside its worker, as a cancel or a sweep does: the terminal write releases its pins and registers the
 * returned steps' objects for reclaim.
 * @param f - The run.
 * @returns Nothing.
 */
async function endRun(f: ExecutionFixture): Promise<void> {
  await miniToolExecutionService.failMiniToolExecutionAdmission(f.taskId, { code: "mini_tool_failed", message: "tool_failed" });
}

describe("a derived step output (erase, VACE window, SAM3 RLE)", () => {
  it("MO01 a done message records the step done with its object and the upstream's link, pins it on the run, and registers nothing", async () => {
    const run = await derivedRun();
    const answer = await recordModelStepOutput()(messageFor(run.f, "derived", run.stepId, run.key, { status: "done" }));
    expect(answer).toMatchObject({ outcome: "done" });
    const row = await stepRow(run.stepId);
    expect(row).toMatchObject({ status: "done", outcome: "done" });
    expect(row.result).toMatchObject({ object: run.key, providerURL: run.link });
    expect(await pinned(run.f, run.key)).toBe(true);
    expect(await reclaimed(run.key)).toBe(false);
    expect(await ledgerOf(run.key)).toEqual({ assets: 0, refs: 0, grants: [] });
  });

  it.each([["refused", "source_unreachable"], ["failed", "fetch_failed"]] as const)("MO02 a %s message records the step failed tool_failed and retires its object", async (status, reason) => {
    const run = await derivedRun();
    const answer = await recordModelStepOutput()(messageFor(run.f, "derived", run.stepId, run.key, { status, reason }));
    expect(answer).toMatchObject({ outcome: "failed" });
    const row = await stepRow(run.stepId);
    expect(row).toMatchObject({ status: "failed", outcome: "failed" });
    expect(row.error).toMatchObject({ code: "failed", message: "tool_failed" });
    expect(await pinned(run.f, run.key)).toBe(false);
    expect(await reclaimed(run.key)).toBe(true);
    expect(await ledgerOf(run.key)).toEqual({ assets: 0, refs: 0, grants: [] });
  });

  it("MO03 a message that arrives after the run ended writes nothing and pins nothing; the object is reclaimed through the end's row", async () => {
    const run = await derivedRun();
    await endRun(run.f);
    expect(await reclaimed(run.key)).toBe(true);
    const answer = await recordModelStepOutput()(messageFor(run.f, "derived", run.stepId, run.key, { status: "done" }));
    expect(answer).toMatchObject({ outcome: "run_ended" });
    expect(await stepRow(run.stepId)).toMatchObject({ outcome: null });
    expect(await pinned(run.f, run.key)).toBe(false);
    expect(await reclaimed(run.key)).toBe(true);
  });

  it("MO04 a repeated message, or a failure after a done one, writes nothing: the first result stands", async () => {
    const run = await derivedRun();
    await recordModelStepOutput()(messageFor(run.f, "derived", run.stepId, run.key, { status: "done" }));
    const first = await stepRow(run.stepId);
    expect(await recordModelStepOutput()(messageFor(run.f, "derived", run.stepId, run.key, { status: "done" }))).toMatchObject({ outcome: "has_result" });
    expect(await recordModelStepOutput()(messageFor(run.f, "derived", run.stepId, run.key, { status: "failed", reason: "fetch_failed" }))).toMatchObject({ outcome: "has_result" });
    expect(await stepRow(run.stepId)).toEqual(first);
    expect(await pinned(run.f, run.key)).toBe(true);
    expect(await reclaimed(run.key)).toBe(false);
  });

  it("MO05 a message whose object is not the step's derived key writes nothing", async () => {
    const run = await derivedRun();
    const other = miniToolExecutionService.modelStepObjectKey(1, run.stepId);
    expect(await recordModelStepOutput()(messageFor(run.f, "derived", run.stepId, other, { status: "done" }))).toMatchObject({ outcome: "not_its_step" });
    expect(await stepRow(run.stepId)).toMatchObject({ outcome: null });
    expect(await pinned(run.f, other)).toBe(false);
  });

  it("MO06 a message naming a step the run does not hold writes nothing", async () => {
    const run = await derivedRun();
    const ghost = crypto.randomUUID();
    const answer = await recordModelStepOutput()(messageFor(run.f, "derived", ghost, miniToolExecutionService.modelStepObjectKey(0, ghost), { status: "done" }));
    expect(answer).toMatchObject({ outcome: "not_its_step" });
    expect(await stepRow(run.stepId)).toMatchObject({ outcome: null });
  });
});

/** A running removal run with its product's grant on its returned generate step. */
interface StagedRun { f: ExecutionFixture; stepId: string; key: string }

/**
 * Seed a running run whose removal step opened its product's grant before the send and returned its link.
 * @returns The run, its step and the granted key.
 * @throws {Error} When the grant cannot be opened.
 */
async function stagedRun(): Promise<StagedRun> {
  const f = await seedExecution(pg, "running");
  await pinExecution(f);
  const [grant] = await openContainerOutputs({ projectId: f.projectId, actingUserId: f.userId, taskId: f.taskId, deadlineAt: Date.now() + 3_600_000,
    outputs: [{ modality: "video", namePrefix: "REMOVE-BG", container: "webm" }] });
  if (grant === undefined) throw new Error("no grant");
  const { stepId } = await endedModelStep(pg, f, [], 0, "bria-fibo-video-background-remover");
  await pg`UPDATE task_upstream_steps SET output = output || ${pg.json({ removeBgOutput: grant })} WHERE id=${stepId}`;
  return { f, stepId, key: grant.storageKey };
}

describe("a staged step output (a removal's product)", () => {
  it("MO11 a done message stages the Worker's report on the step and writes it done, consuming no grant and registering nothing", async () => {
    const run = await stagedRun();
    const message = messageFor(run.f, "staged", run.stepId, run.key, { status: "done", sizeBytes: 1_588_436 }, "video/webm");
    expect(await recordModelStepOutput()(message)).toMatchObject({ outcome: "done" });
    const row = await stepRow(run.stepId);
    expect(row).toMatchObject({ status: "done", outcome: "done" });
    expect(row.result).toMatchObject({ object: run.key });
    expect(row.output.removeBgReport).toMatchObject({ storageKey: run.key, sha256: message.report!.sha256, sizeBytes: 1_588_436, contentType: "video/webm" });
    expect(await ledgerOf(run.key)).toEqual({ assets: 0, refs: 0, grants: [{ consumed: false, voided: false }] });
    // The run's product is not an intermediate: it is never pinned on the run.
    expect(await pinned(run.f, run.key)).toBe(false);
  });

  it.each([
    ["over_cap", (): number => getStorageConfig().upload.max_upload_bytes + 1],
    ["empty", (): number => 0],
  ] as const)("MO12 a report ingestReportRefusal refuses fails the step %s and stages nothing", async (code, size) => {
    const run = await stagedRun();
    expect(await recordModelStepOutput()(messageFor(run.f, "staged", run.stepId, run.key, { status: "done", sizeBytes: size() }, "video/webm"))).toMatchObject({ outcome: "failed" });
    const row = await stepRow(run.stepId);
    expect(row).toMatchObject({ status: "failed", outcome: "failed" });
    expect(row.error).toMatchObject({ code });
    expect(row.output.removeBgReport).toBeUndefined();
    expect(await ledgerOf(run.key)).toMatchObject({ assets: 0, refs: 0 });
  });

  it.each([["refused", "source_unreachable"], ["failed", "fetch_failed"]] as const)("MO13 a %s message fails the step tool_failed and stages nothing", async (status, reason) => {
    const run = await stagedRun();
    expect(await recordModelStepOutput()(messageFor(run.f, "staged", run.stepId, run.key, { status, reason }, "video/webm"))).toMatchObject({ outcome: "failed" });
    const row = await stepRow(run.stepId);
    expect(row.error).toMatchObject({ code: "failed", message: "tool_failed" });
    expect(row.output.removeBgReport).toBeUndefined();
  });

  it("MO14 a message after the run ended stages nothing; the end voided the grant", async () => {
    const run = await stagedRun();
    await endRun(run.f);
    expect(await recordModelStepOutput()(messageFor(run.f, "staged", run.stepId, run.key, { status: "done" }, "video/webm"))).toMatchObject({ outcome: "run_ended" });
    const row = await stepRow(run.stepId);
    expect(row.outcome).toBeNull();
    expect(row.output.removeBgReport).toBeUndefined();
    expect(await ledgerOf(run.key)).toEqual({ assets: 0, refs: 0, grants: [{ consumed: false, voided: true }] });
  });

  it("MO15 a message for another key than the step's grant, or for a step with a result, stages nothing", async () => {
    const run = await stagedRun();
    const elsewhere = `video/out/${crypto.randomUUID()}.webm`;
    expect(await recordModelStepOutput()(messageFor(run.f, "staged", run.stepId, elsewhere, { status: "done" }, "video/webm"))).toMatchObject({ outcome: "not_its_step" });
    expect((await stepRow(run.stepId)).outcome).toBeNull();
    await recordModelStepOutput()(messageFor(run.f, "staged", run.stepId, run.key, { status: "done", sizeBytes: 4096 }, "video/webm"));
    const first = await stepRow(run.stepId);
    expect(await recordModelStepOutput()(messageFor(run.f, "staged", run.stepId, run.key, { status: "done", sizeBytes: 9999 }, "video/webm"))).toMatchObject({ outcome: "has_result" });
    expect(await stepRow(run.stepId)).toEqual(first);
  });
});

describe("messages and the run's end in any order (state table F15 invariants)", () => {
  it("MO21 the step's result is written once, by the first message before the end; nothing is pinned after the end; every unpinned object is reclaimed", async () => {
    const event = fc.constantFrom("done" as const, "refused" as const, "end" as const);
    await fc.assert(fc.asyncProperty(fc.array(event, { minLength: 1, maxLength: 5 }), async (events) => {
      const run = await derivedRun();
      let ended = false;
      let expected: "done" | "failed" | null = null;
      for (const step of events) {
        if (step === "end") {
          if (!ended) await endRun(run.f);
          ended = true;
          continue;
        }
        await recordModelStepOutput()(messageFor(run.f, "derived", run.stepId, run.key, step === "done" ? { status: "done" } : { status: "refused", reason: "source_unreachable" }));
        if (!ended && expected === null) expected = step === "done" ? "done" : "failed";
      }
      const row = await stepRow(run.stepId);
      expect(row.outcome).toBe(expected);
      expect(await pinned(run.f, run.key)).toBe(expected === "done" && !ended);
      expect(await reclaimed(run.key)).toBe(expected === "failed" || ended);
      expect(await ledgerOf(run.key)).toEqual({ assets: 0, refs: 0, grants: [] });
    }), { numRuns: 12 });
  });
});
