// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The worker's Timeline execution job (inner#1711 design §3.5, §5.2, §5.3, §6; acceptance V2, V4).
 *
 * `runTimelineExecution(job, token)` is the `timeline` queue's processor. A pickup takes the row with a new attempt
 * and fence (claim from queued, retry from running) and never moves the original deadline; it reads the container
 * job before submitting it, submits the fixed `timeline:<executionId>` job, and throws `StillRunning` while the job
 * runs. The job carries provider's plan of where its model calls go (inner#1743). Only a terminal report settles: each
 * call is recorded by the cost provider's relay gave it under `timeline:<executionId>:<seq>` (a pending cost is looked
 * up later, once the charge is decided; a cut-off call is a zero row marked missing), an upstream error no row, the
 * container one row; then the `billed_at` gate decides whether this writer charges actual use: it writes a `timeline_execution` charge request in
 * the same commit as `billed_at` and then settles it (inner#1617), and a settle that fails leaves the request pending
 * for the sweep without failing the execution. Acceptance held no credits, so no path releases a hold and no charge
 * names one; the run has no spend ceiling of its own. The job lock is re-checked before the source insert, the usage,
 * the charge and the terminal transition.
 *
 * Real database and Yjs database; the ingest Worker is a stand-in on `INGEST_BASE_URL`, the Manifest is served from
 * a stubbed storage read, and only the credit engine's settle and hold release are doubles, so they can be counted.
 * The charge request itself is the real row.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

const settle = vi.hoisted(() => vi.fn(async (_requestId: string): Promise<Record<string, unknown> | null> => null));
const release = vi.hoisted(() => vi.fn(async (_referenceId: string): Promise<void> => {}));
// Runs just before the running-task gate judges an execution: a case puts another pickup's claim here.
const beforeClaim = vi.hoisted(() => ({ run: async (_executionId: string): Promise<void> => {} }));

vi.mock("@breatic/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof DomainModule>();
  return {
    ...actual,
    creditLotService: { ...actual.creditLotService, settleCharge: settle },
    creditHoldService: { ...actual.creditHoldService, releaseHold: release },
    runningSlotService: {
      ...actual.runningSlotService,
      claimWithinLimit: async (executionId: string) => {
        await beforeClaim.run(executionId);
        return actual.runningSlotService.claimWithinLimit(executionId);
      },
    },
  };
});

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_count: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

import type * as DomainModule from "@breatic/domain";
import fc from "fast-check";
import { createHash, generateKeyPairSync } from "node:crypto";
import { createPgClient, createQueue, env, getStreamRedis, getTimelineConfig, getWorkerConfig, initCore, loadLocales } from "@breatic/core";
import { initProvider, provider, toChargeCredits, USAGE_LOOKUP_QUEUE, timelineExecutionRepo } from "@breatic/domain";
import { NoUpstreamAvailable, type CostLookup } from "@breatic/provider";
import { t } from "@breatic/shared";
import { webAnimationSpaceDocName } from "@breatic/shared";
import { openModelKeys } from "@breatic/shared/space-content";
import { WEB_ANIMATION_CONTAINER_CLASS, webAnimationJobRequestSchema } from "@breatic/shared/web-animation-job";
import { runTimelineExecution } from "@worker/handlers/timeline/web-animation-execution.js";
import {
  CALLS,
  LEGACY_CALLS,
  asJob,
  captureErrorLogs,
  expectedSource,
  featureDisabled,
  holdsFor,
  installFakeIngest,
  isWaiting,
  jobFor,
  json,
  manifest,
  read,
  report,
  seedExecution,
  serveManifest,
  sourceRows,
  usageRows,
  type ExecutionFixture,
  type FakeIngest,
  type IngestCall,
  type StartState,
} from "@integration-tests/__tests__/timeline-worker-fixtures.js";

let sql: ReturnType<typeof createPgClient>;
let errorLogs: () => Record<string, unknown>[];
const owned: string[] = [];

/** The ingest Worker's key pair: every submit seals the run's keys to the public half (inner#1953). */
const PAIR = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
/** Our OpenRouter key on this deployment, the only key of ours the suite sets. */
const DEPLOYMENT_KEY = "sk-or-deployment-timeline-suite";
/** This suite's environment: our key and the Worker's public key. */
const ENV = { ...process.env, OPENROUTER_API_KEY: DEPLOYMENT_KEY, INGEST_KEY_SEAL_PUBLIC_KEY: PAIR.publicKey };

beforeAll(() => {
  initCore(ENV);
  loadLocales();
  initProvider();
  errorLogs = captureErrorLogs("timeline-worker");
  sql = createPgClient(inject("DATABASE_URL"), { name: "timeline-worker-driver", max: 6, prepare: false });
});

beforeEach(() => {
  settle.mockReset();
  settle.mockImplementation(async () => ({ billed: true, charged: "0", shortfall: "0", studioId: null, lotIds: [] }));
  release.mockReset();
});

afterEach(async () => {
  // A lookup is queued under its hash, so the next case's hand-off of the same call would find this one.
  await lookupQueue().remove(lookupJobId(INTERRUPTED_LOOKUP));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (owned.length > 0) await sql`UPDATE timeline_executions SET deleted_at = now() WHERE id = ANY(${owned}::uuid[])`;
  owned.length = 0;
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

const TOKEN = "lock-token";

const INTERRUPTED_LOOKUP: CostLookup = { upstream: "openrouter", generationId: "gen-3" };

let lookups: ReturnType<typeof createQueue> | undefined;

/**
 * The queue a pending cost is looked up on.
 * @returns It.
 */
function lookupQueue(): ReturnType<typeof createQueue> {
  lookups ??= createQueue(USAGE_LOOKUP_QUEUE);
  return lookups;
}

/**
 * The id a lookup is queued under.
 * @param lookup - The lookup.
 * @returns Its job id.
 */
function lookupJobId(lookup: CostLookup): string {
  return createHash("sha256").update(JSON.stringify(lookup)).digest("hex");
}

/**
 * The lookup queued for the interrupted call of an execution, if one is.
 * @param fx - The execution.
 * @returns The job's data, or undefined.
 */
async function queuedLookup(fx: ExecutionFixture): Promise<Record<string, unknown> | undefined> {
  const job = await lookupQueue().getJob(lookupJobId(INTERRUPTED_LOOKUP));
  const data = job?.data as Record<string, unknown> | undefined;
  return data?.["operationKey"] === `timeline:${fx.execution.id}` ? data : undefined;
}

/**
 * The upstream each charge request of an execution names.
 * @param executionId - The execution.
 * @returns Their providers.
 */
async function chargeProviders(executionId: string): Promise<Array<string | null>> {
  const rows = await sql<{ provider: string | null }[]>`SELECT provider FROM credit_charge_requests WHERE reference_id = ${executionId}`;
  return rows.map((row) => row.provider);
}

/**
 * Seed an execution this suite cleans up.
 * @param state - Where it starts.
 * @returns The fixture.
 */
async function seed(state: StartState): Promise<ExecutionFixture> {
  const fx = await seedExecution(sql, state);
  owned.push(fx.execution.id);
  return fx;
}

/**
 * Run one pickup; waiting for a later pickup is a normal outcome.
 * @param fx - The execution.
 * @param lockAnswers - What the job lock answers, call by call.
 * @param token - The attempt's lock token.
 * @returns The job the pickup ran with.
 * @throws {unknown} Anything other than "wait for the next pickup".
 */
async function pickUp(fx: ExecutionFixture, lockAnswers: number[] = [1], token = TOKEN): Promise<ReturnType<typeof jobFor>> {
  const job = jobFor(fx.execution.id, lockAnswers);
  try {
    await runTimelineExecution(asJob(job), token);
  } catch (err) {
    if (!isWaiting(err)) throw err;
  }
  return job;
}

/** One charge request, as the credit engine stores it. */
interface ChargeRequest {
  id: string;
  kind: string;
  projectId: string | null;
  actorUserId: string;
  amount: number;
  referenceId: string;
  releaseHold: string | null;
  status: string;
  attempts: number;
  lastError: string | null;
}

/**
 * The charge requests written for one execution.
 * @param executionId - The execution.
 * @returns Its requests.
 */
async function chargesFor(executionId: string): Promise<ChargeRequest[]> {
  const rows = await sql<{
    id: string; kind: string; project_id: string | null; actor_user_id: string; amount: string; reference_id: string;
    release_hold: string | null; status: string; attempts: number; last_error: string | null;
  }[]>`
    SELECT id, kind, project_id, actor_user_id, amount::text AS amount, reference_id, release_hold, status, attempts, last_error
    FROM credit_charge_requests WHERE reference_id = ${executionId}
  `;
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    projectId: row.project_id,
    actorUserId: row.actor_user_id,
    amount: Number(row.amount),
    referenceId: row.reference_id,
    releaseHold: row.release_hold,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
  }));
}

/**
 * How many times the credit engine was asked to settle one execution's requests.
 * @param executionId - The execution.
 * @returns The settle calls naming one of its requests.
 */
async function settlesFor(executionId: string): Promise<number> {
  const ids = new Set((await chargesFor(executionId)).map((request) => request.id));
  return settle.mock.calls.filter(([requestId]) => ids.has(requestId)).length;
}

/**
 * The usage rows a report with one completed call and one interrupted call leaves, before the container row: the
 * interrupted call's cost is pending, so it waits for its lookup and writes no row yet.
 * @param executionId - The execution.
 * @returns The model row.
 */
function modelRows(executionId: string): Record<string, unknown>[] {
  const model = getTimelineConfig().web_animation.model;
  return [
    {
      source: "model", provider: "openrouter", model, feature: "timeline_web_animation",
      cost_identity: `timeline:${executionId}:1`, cost_source: "provider", cost_usd: 0.0125, credits: 1.25 * env.CREDIT_MULTIPLIER,
      input_tokens: 1_200, cached_input_tokens: 200, output_tokens: 300, reasoning_tokens: 100,
    },
  ];
}

/** Spies on the stream Redis client's append and publish, read by their recorded calls. */
interface Spies {
  xadd: { mock: { calls: unknown[][] } };
  publish: { mock: { calls: unknown[][] } };
}

/**
 * How many execution changes a spied stream append sent for the execution's Motion Space, and how many Space
 * task-list signals a spied publish sent for its Project.
 * @param spies - The spies on the stream Redis client's append and publish.
 * @param spies.xadd - The append spy.
 * @param spies.publish - The publish spy.
 * @param fx - The execution.
 * @returns Both counts.
 */
function signalsFor(spies: Spies, fx: ExecutionFixture): { doc: number; meta: number } {
  const docName = webAnimationSpaceDocName(fx.projectId, fx.spaceId);
  const doc = spies.xadd.mock.calls.filter((call) => call.some((arg) => typeof arg === "string" && arg.includes(`"docName":"${docName}"`) && arg.includes("space-tasks-version"))).length;
  // The old Project channel, written out because its builder is gone; nothing may send on it.
  const channel = `${env.REDIS_KEY_PREFIX}:project:${fx.projectId}:space-tasks:changed`;
  return { doc, meta: spies.publish.mock.calls.filter(([published]) => published === channel).length };
}

/**
 * Spy on the stream Redis client's append and publish.
 * @returns The spies.
 */
function spyOnSignals(): Spies {
  return { xadd: vi.spyOn(getStreamRedis(), "xadd"), publish: vi.spyOn(getStreamRedis(), "publish") };
}

/**
 * What the credit engine must be asked to charge: the recorded rows' credits, settled once.
 * @param fx - The execution.
 * @returns The charge input.
 */
async function expectedCharge(fx: ExecutionFixture): Promise<Record<string, unknown>> {
  const rows = await usageRows(sql, fx.execution.id);
  return expect.objectContaining({
    kind: "timeline_execution",
    projectId: fx.projectId,
    actorUserId: fx.userId,
    amount: toChargeCredits(rows.reduce((sum, row) => sum + row.credits, 0)),
    referenceId: fx.execution.id,
  });
}

/**
 * Assert no hold exists for the execution, none was released and no charge names one: acceptance held nothing.
 * @param fx - The execution.
 */
async function expectNothingHeld(fx: ExecutionFixture): Promise<void> {
  expect((await chargesFor(fx.execution.id)).filter((request) => request.releaseHold !== null)).toEqual([]);
  expect(release.mock.calls.filter(([referenceId]) => referenceId === fx.execution.id)).toEqual([]);
  expect(await holdsFor(sql, fx.execution.id)).toEqual([]);
}

/**
 * A submission's body without the keys sealed for it alone.
 * @param body - The body the Worker received.
 * @returns The rest of it.
 */
function withoutSealedKeys(body: unknown): Record<string, unknown> {
  const { sealedKeys: _sealed, ...rest } = body as Record<string, unknown>;
  return rest;
}

describe("picking up a queued execution", () => {
  it("claims it with a new fence, records the job before submitting it, and submits the fixed job under the original deadline", async () => {
    const fx = await seed("queued");
    const ingest = installFakeIngest(fx);
    await pickUp(fx);
    const row = await read(fx.execution.id);
    expect(row).toMatchObject({ status: "running", attempt: 1, deadlineAt: fx.execution.deadlineAt });
    expect(row.fence).toMatch(/^[0-9a-f-]{36}$/);
    const jobId = `timeline:${fx.execution.id}`;
    const deadlineAt = Date.parse(fx.execution.deadlineAt);
    // The step holds the job once, as its request.
    expect(row.steps).toEqual([
      { kind: "container_job", request: expect.objectContaining({ jobId, containerClass: WEB_ANIMATION_CONTAINER_CLASS, deadlineAt }) },
    ]);
    expect(ingest.calls.map((call) => call.route)).toEqual(["read", "submit"]);
    const config = getTimelineConfig().web_animation;
    // The raw body, not a parse of it: the request carries no spend ceiling, and a parse would strip one.
    expect(ingest.calls[1]!.body).not.toHaveProperty("costCeilingUsd");
    const submitted = webAnimationJobRequestSchema.parse(ingest.calls[1]!.body);
    expect(submitted).toEqual({
      containerClass: WEB_ANIMATION_CONTAINER_CLASS,
      jobId,
      deadlineAt,
      prompt: "A red square slides in",
      viewport: submitted.viewport,
      fps: { num: 24, den: 1 },
      durationFrames: 96,
      packageKey: fx.packageKey,
      manifestKey: fx.manifestKey,
      fontSetVersion: config.font_set_version,
      maxPackageBytes: config.max_package_bytes,
      maxTokens: config.max_tokens,
      callTimeoutMs: config.call_timeout_ms,
      model: config.model,
      messagesPlan: provider().llm.messagesPlan(config.model),
      // Each submission names this execution's queue job as its waiter (inner#2072 design 4.8) and carries the keys
      // sealed for itself (inner#1953).
      waiter: { queue: "timeline", jobId: fx.execution.id },
      sealedKeys: expect.any(String),
      retentionMs: getWorkerConfig().completion_retention_ms,
    });
    // Our key for the plan's upstreams travels sealed with the submit, never in the stored step (inner#1953).
    expect(await openModelKeys(submitted.sealedKeys!, PAIR.privateKey)).toEqual({ openrouter: DEPLOYMENT_KEY });
    expect(JSON.stringify(row.steps)).not.toContain(DEPLOYMENT_KEY);
    expect(JSON.stringify(row.steps)).not.toContain("sealedKeys");
    expect(submitted.messagesPlan!.candidates.length).toBeGreaterThan(0);
    expect(submitted.viewport.width * 9).toBe(submitted.viewport.height * 16);
    expect(await chargesFor(fx.execution.id)).toEqual([]);
    expect(await usageRows(sql, fx.execution.id)).toEqual([]);
  });

  it("waits for the next pickup by throwing StillRunning while the job runs", async () => {
    const fx = await seed("queued");
    installFakeIngest(fx);
    const job = jobFor(fx.execution.id);
    await expect(runTimelineExecution(asJob(job), TOKEN)).rejects.toSatisfy(isWaiting);
  });
});

// Two pickups of one execution can meet (a stalled worker, a redelivered
// job). One that read the row as queued while another claimed it must not run
// under that claim: the gate answers ended, and this pickup reads the row
// again and retries it under a fence of its own (inner#1968).
describe("a pickup that finds the execution claimed by another meanwhile", () => {
  afterEach(() => {
    beforeClaim.run = async () => {};
  });

  it("retries it with a new attempt and fence of its own", async () => {
    const fx = await seed("queued");
    const ingest = installFakeIngest(fx);
    let other: { attempt: number; fence: string | null } | undefined;
    beforeClaim.run = async (executionId) => {
      beforeClaim.run = async () => {};
      const claimed = await timelineExecutionRepo.transition({ id: executionId, event: { type: "claim" } });
      if (!claimed.applied) throw new Error("the other pickup's claim did not apply");
      other = { attempt: claimed.row.attempt, fence: claimed.row.fence };
    };
    await pickUp(fx);
    const row = await read(fx.execution.id);
    expect(other).toEqual({ attempt: 1, fence: expect.any(String) });
    expect(row).toMatchObject({ status: "running", attempt: 2 });
    expect(row.fence).not.toBeNull();
    expect(row.fence).not.toBe(other!.fence);
    // The other claim submitted nothing here, so this pickup finds no job and submits it once.
    expect(ingest.calls.map((call) => call.route)).toEqual(["read", "submit"]);
  });
});

// An execution is admitted once, at its acceptance, on a balance above zero,
// and holds nothing; like a generation, one that then waits for a running
// slot starts when its turn comes, and a spend limit reached or a balance gone
// meanwhile only lets it run past them (inner#1968 design 3.10).
describe("a queued execution that waited for a running slot", () => {
  const PAID = { ...ENV, PAYMENT_ENABLED: "true", STRIPE_SECRET_KEY: "sk_test_unused_by_this_suite", STRIPE_WEBHOOK_SECRET: "whsec_unused_by_this_suite" };
  beforeAll(() => {
    initCore(PAID);
  });
  afterAll(() => {
    initCore(ENV);
  });

  it.each(["a spend limit of 0", "no credits left"])("starts when its turn comes with %s", async (situation) => {
    const fx = await seed("queued");
    await sql`update timeline_executions set slot_wait_since = now() - interval '1 minute', slot_checked_at = now(), slot_wait_limit = 2 where id = ${fx.execution.id}`;
    if (situation === "a spend limit of 0") {
      await sql`insert into studio_spend_limits(studio_id, member_default_credits, studio_monthly_credits, updated_by_user_id) values (${fx.studioId}, 0, null, ${fx.userId})`;
    }
    installFakeIngest(fx);
    await pickUp(fx);
    expect(await read(fx.execution.id)).toMatchObject({ status: "running", attempt: 1 });
  });
});

describe("picking up a running execution again", () => {
  it("retries with a new attempt and fence, keeps the deadline, and reads the job instead of submitting it again", async () => {
    const fx = await seed("queued");
    const ingest = installFakeIngest(fx);
    await pickUp(fx);
    const first = await read(fx.execution.id);
    ingest.read = () => json(report(fx, "running", { calls: [CALLS.completed] }));
    await pickUp(fx);
    const second = await read(fx.execution.id);
    expect(second).toMatchObject({ status: "running", attempt: 2, deadlineAt: fx.execution.deadlineAt });
    expect(second.fence).not.toBeNull();
    expect(second.fence).not.toBe(first.fence);
    expect(ingest.calls.map((call) => [call.route, call.jobId])).toEqual([
      ["read", `timeline:${fx.execution.id}`],
      ["submit", `timeline:${fx.execution.id}`],
      ["read", `timeline:${fx.execution.id}`],
    ]);
  });

  it("signals the Space nothing when a pickup finds the job in the phase it already noted", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "running", { phase: "writing" }));
    await pickUp(fx);
    expect((await read(fx.execution.id)).phase).toBe("writing");
    const spies = spyOnSignals();
    await pickUp(fx);
    expect(await read(fx.execution.id)).toMatchObject({ status: "running", attempt: 3, phase: "writing" });
    expect(signalsFor(spies, fx)).toEqual({ doc: 0, meta: 0 });
  });

  it("signals the Space once when a pickup finds the job in a new phase", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "running", { phase: "writing" }));
    await pickUp(fx);
    const spies = spyOnSignals();
    ingest.read = () => json(report(fx, "running", { phase: "validating" }));
    await pickUp(fx);
    expect((await read(fx.execution.id)).phase).toBe("validating");
    expect(signalsFor(spies, fx)).toEqual({ doc: 1, meta: 0 });
  });

  it("does not settle a report that has not ended", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "running", { calls: [CALLS.completed, CALLS.interrupted] }));
    await pickUp(fx);
    expect(await read(fx.execution.id)).toMatchObject({ status: "running", attempt: 2, billedAt: null });
    expect(ingest.calls.map((call) => call.route)).toEqual(["read"]);
    expect(await usageRows(sql, fx.execution.id)).toEqual([]);
    expect(await chargesFor(fx.execution.id)).toEqual([]);
    await expectNothingHeld(fx);
  });

  it("still submits the same job from a step stored with the job's fields beside its request", async () => {
    const fx = await seed("queued");
    const ingest = installFakeIngest(fx);
    await pickUp(fx);
    const [stored] = (await read(fx.execution.id)).steps as [{ request: Record<string, unknown> }];
    const { jobId, containerClass, deadlineAt } = stored.request;
    const older = [{ kind: "container_job", jobId, containerClass, deadlineAt, request: stored.request }];
    // The step was read back from jsonb, so every value in it is JSON.
    await sql`UPDATE timeline_executions SET steps = ${sql.json(older)} WHERE id = ${fx.execution.id}`;
    await pickUp(fx);
    const submits = ingest.calls.filter((call) => call.route === "submit");
    expect(ingest.calls.map((call) => [call.route, call.jobId])).toEqual([
      ["read", `timeline:${fx.execution.id}`],
      ["submit", `timeline:${fx.execution.id}`],
      ["read", `timeline:${fx.execution.id}`],
      ["submit", `timeline:${fx.execution.id}`],
    ]);
    // The keys are sealed afresh for each submission; the job is the same.
    expect(withoutSealedKeys(submits[1]!.body)).toEqual(withoutSealedKeys(submits[0]!.body));
  });

  // The transport already resent the submit; a container that still could not start fails the run, which the user
  // starts again.
  it("fails the execution as internal when the Worker still answers 503 to the submit, charging nothing", async () => {
    const fx = await seed("queued");
    const ingest = installFakeIngest(fx);
    ingest.submit = () => new Response("container unavailable", { status: 503 });
    const job = await pickUp(fx);
    const row = await read(fx.execution.id);
    expect(row.status).toBe("failed");
    expect(row.failureReason).toBe("internal");
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(ingest.calls.filter((call) => call.route === "submit").length).toBeLessThanOrEqual(3);
    // No container started, so there is no job to cancel (inner#2072 design 4.8).
    expect(ingest.calls.filter((call) => call.route === "cancel")).toEqual([]);
    expect(await chargesFor(fx.execution.id)).toEqual([]);
    await expectNothingHeld(fx);
  });
});

describe("picking up a cancelling execution", () => {
  // The server sent the cancel once; the pickup only reads the job's report.
  it("reads the cancelled report and acknowledges it, sending no cancel and settling what it spent", async () => {
    const fx = await seed("cancelling");
    const ingest = installFakeIngest(fx);
    const cancelled = report(fx, "cancelled", { calls: [CALLS.completed, CALLS.interrupted] });
    ingest.cancel = () => json(cancelled);
    ingest.read = () => json(cancelled);
    await pickUp(fx);
    const row = await read(fx.execution.id);
    expect(row).toMatchObject({ status: "cancelled", fence: null });
    expect(ingest.calls.filter((call) => call.route === "cancel")).toEqual([]);
    expect(ingest.calls.filter((call) => call.route === "submit")).toEqual([]);
    expect((await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model")).toEqual(modelRows(fx.execution.id));
    expect(await chargesFor(fx.execution.id)).toEqual([await expectedCharge(fx)]);
    await expectNothingHeld(fx);
  });

  it("acknowledges a cancel that reached the Worker before any submit, charging and releasing nothing", async () => {
    const fx = await seed("cancelling");
    const ingest = installFakeIngest(fx);
    const before = report(fx, "cancelled_before_submit", { calls: [], container: null });
    ingest.cancel = () => json(before);
    ingest.read = () => json(before);
    await pickUp(fx);
    expect((await read(fx.execution.id)).status).toBe("cancelled");
    expect(ingest.calls.filter((call) => call.route === "submit")).toEqual([]);
    expect(await usageRows(sql, fx.execution.id)).toEqual([]);
    expect(await chargesFor(fx.execution.id)).toEqual([]);
    await expectNothingHeld(fx);
  });
});

describe("settling a terminal report", () => {
  it("records the source, one row per settled call and the container, charges once and succeeds", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "done"));
    await serveManifest(fx, manifest());
    await pickUp(fx);
    const sources = await sourceRows(sql, fx.execution.id);
    expect(sources).toEqual([expectedSource(fx, getTimelineConfig().web_animation.font_set_version)]);
    const row = await read(fx.execution.id);
    expect(row).toMatchObject({ status: "succeeded", resultSourceVersionId: sources[0]!.id, fence: null });
    const rows = await usageRows(sql, fx.execution.id);
    expect(rows.filter((r) => r.source === "model")).toEqual(modelRows(fx.execution.id));
    expect(rows.filter((r) => r.source === "container")).toEqual([
      expect.objectContaining({ feature: "timeline_web_animation", cost_identity: null, provider: "cloudflare" }),
    ]);
    expect(rows.some((r) => r.cost_identity === `timeline:${fx.execution.id}:2`)).toBe(false);
    const charged = await expectedCharge(fx);
    expect(await chargesFor(fx.execution.id)).toEqual([charged]);
    expect(await settlesFor(fx.execution.id)).toBe(1);
    const amount = toChargeCredits(rows.reduce((sum, r) => sum + r.credits, 0));
    expect(Number(row.billedCredits)).toBe(amount);
    expect(row.billedAt).not.toBeNull();
    await expectNothingHeld(fx);
    expect(await chargeProviders(fx.execution.id)).toEqual(["openrouter"]);
    expect(await queuedLookup(fx)).toEqual(expect.objectContaining({
      lookup: INTERRUPTED_LOOKUP, upstream: "openrouter", feature: "timeline_web_animation", charge: true,
      model: getTimelineConfig().web_animation.model, source: "model",
    }));
  });

  it("reads a report from a Worker deployed before the plan: every call is a logged zero row, missing its cost", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "failed", { calls: [LEGACY_CALLS.completed, LEGACY_CALLS.interrupted] }));
    await pickUp(fx);
    const models = (await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model");
    // Such a Worker sends every call to OpenRouter.
    expect(models.map((r) => [r.cost_identity, r.provider, r.cost_source, r.cost_usd, r.input_tokens])).toEqual([
      [`timeline:${fx.execution.id}:1`, "openrouter", "missing", 0, 1_200],
      [`timeline:${fx.execution.id}:3`, "openrouter", "missing", 0, 900],
    ]);
    for (const seq of [1, 3]) expect(errorLogs()).toContainEqual(expect.objectContaining({ executionId: fx.execution.id, seq }));
    expect(await queuedLookup(fx)).toBeUndefined();
  });

  it("logs a cost the report carries in a shape provider does not read and records the call at zero", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    const garbled = { ...CALLS.completed, cost: { state: "known", usd: -1 } };
    ingest.read = () => json(report(fx, "failed", { calls: [garbled] }));
    await pickUp(fx);
    const models = (await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model");
    expect(models.map((r) => [r.cost_source, r.cost_usd])).toEqual([["missing", 0]]);
    expect(errorLogs()).toContainEqual(expect.objectContaining({ executionId: fx.execution.id, seq: 1, msg: "timeline_model_call_cost_unreadable" }));
  });

  it("queues the pending lookup even when another writer already charged the run", async () => {
    const fx = await seed("running");
    await sql`UPDATE timeline_executions SET billed_at = now(), billed_credits = 1 WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "failed"));
    await pickUp(fx);
    expect(await chargesFor(fx.execution.id)).toEqual([]);
    expect(await queuedLookup(fx)).toEqual(expect.objectContaining({ lookup: INTERRUPTED_LOOKUP }));
  });

  // The Durable Object expires a job at its deadline, which is the row's own; the drain then still lies ahead.
  it("settles an expired report on a running row within the drain and ends the execution expired, still settling what it spent", async () => {
    const fx = await seed("running");
    await sql`UPDATE timeline_executions SET deadline_at = now() - interval '10 milliseconds' WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "expired"));
    await pickUp(fx);
    expect(await read(fx.execution.id)).toMatchObject({ status: "expired", fence: null, resultSourceVersionId: null });
    expect((await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model")).toEqual(modelRows(fx.execution.id));
    expect(await chargesFor(fx.execution.id)).toEqual([await expectedCharge(fx)]);
    await expectNothingHeld(fx);
  });

  it("settles a failed report, recording a call the crash cut off at zero, and fails with the report's reason", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "failed", { calls: [CALLS.completed, CALLS.cutOff] }));
    await pickUp(fx);
    expect(await read(fx.execution.id)).toMatchObject({ status: "failed", failureReason: "dsh_failed", resultSourceVersionId: null });
    const models = (await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model");
    expect(models.map((r) => [r.cost_identity, r.cost_source, r.cost_usd])).toEqual([
      [`timeline:${fx.execution.id}:1`, "provider", 0.0125],
      [`timeline:${fx.execution.id}:4`, "missing", 0],
    ]);
    expect(await sourceRows(sql, fx.execution.id)).toEqual([]);
    expect(await chargesFor(fx.execution.id)).toEqual([await expectedCharge(fx)]);
    await expectNothingHeld(fx);
  });

  it("fails a done report whose Manifest does not match the accepted input, still settling what it spent", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "done"));
    await serveManifest(fx, manifest({ fps: { num: 30, den: 1 } }));
    await pickUp(fx);
    expect(await read(fx.execution.id)).toMatchObject({ status: "failed", failureReason: "fps_mismatch", resultSourceVersionId: null });
    expect(await sourceRows(sql, fx.execution.id)).toEqual([]);
    expect((await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model")).toEqual(modelRows(fx.execution.id));
    expect(await chargesFor(fx.execution.id)).toEqual([await expectedCharge(fx)]);
    await expectNothingHeld(fx);
  });

  // inner#1617: the request committed with billed_at, so a settle that fails loses nothing. The execution still
  // ends as it should, and the request waits pending, its failure counted on the row by the credit engine, for
  // the sweep. The settle here is the real one, refused by the ledger, so the engine's own count is what is read.
  it("keeps the request pending, records and logs the failure, and still succeeds when the settle fails", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "done"));
    await serveManifest(fx, manifest());
    const { creditLotService: real } = await vi.importActual<typeof DomainModule>("@breatic/domain");
    settle.mockImplementation((requestId) => real.settleCharge(requestId) as Promise<Record<string, unknown> | null>);
    // DDL takes no bind parameters; the id is a uuid this suite minted.
    await sql.unsafe(`ALTER TABLE credit_ledger ADD CONSTRAINT timeline_ledger_block CHECK (reference_id IS DISTINCT FROM '${fx.execution.id}') NOT VALID`);
    try {
      await pickUp(fx);
    } finally {
      await sql.unsafe("ALTER TABLE credit_ledger DROP CONSTRAINT timeline_ledger_block");
    }
    const row = await read(fx.execution.id);
    expect(row.status).toBe("succeeded");
    expect(row.billedAt).not.toBeNull();
    const requests = await chargesFor(fx.execution.id);
    expect(requests).toEqual([await expectedCharge(fx)]);
    expect(requests[0]).toMatchObject({ status: "pending", attempts: 1 });
    expect(requests[0]!.lastError).toContain("timeline_ledger_block");
    expect(errorLogs()).toContainEqual(
      expect.objectContaining({
        msg: "credit_charge_settle_failed",
        executionId: fx.execution.id,
        userId: fx.userId,
        projectId: fx.projectId,
        requestId: requests[0]!.id,
      }),
    );
  });

  it("writes no charge request when the billed_at update rolls back with it", async () => {
    // The request and billed_at share one commit: a request refused by the database takes billed_at with it, so a
    // later pickup still finds the execution unbilled and charges it then.
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "done"));
    await serveManifest(fx, manifest());
    // DDL takes no bind parameters; the id is a uuid this suite minted.
    await sql.unsafe(`ALTER TABLE credit_charge_requests ADD CONSTRAINT timeline_worker_block CHECK (reference_id <> '${fx.execution.id}') NOT VALID`);
    try {
      await pickUp(fx).catch(() => undefined);
    } finally {
      await sql`ALTER TABLE credit_charge_requests DROP CONSTRAINT timeline_worker_block`;
    }
    expect(await chargesFor(fx.execution.id)).toEqual([]);
    expect((await read(fx.execution.id)).billedAt).toBeNull();
    await pickUp(fx, [1], "after-rollback");
    expect(await chargesFor(fx.execution.id)).toEqual([await expectedCharge(fx)]);
    expect((await read(fx.execution.id)).status).toBe("succeeded");
  });

  it("charges and releases nothing when another writer already set billed_at", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "done"));
    await serveManifest(fx, manifest());
    expect(await timelineExecutionRepo.markBilled(fx.execution.id, "1.25")).toBe(true);
    await pickUp(fx);
    expect((await read(fx.execution.id)).status).toBe("succeeded");
    expect(await chargesFor(fx.execution.id)).toEqual([]);
    await expectNothingHeld(fx);
  });

  it("finishes a run whose earlier writer charged and lost its lock, without a second charge or row", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "done"));
    await serveManifest(fx, manifest());
    await pickUp(fx, [1, 1, 1, 0], "first-token").catch(() => undefined);
    expect(await chargesFor(fx.execution.id)).toHaveLength(1);
    const rowsAfterFirst = await usageRows(sql, fx.execution.id);
    await pickUp(fx, [1], "second-token");
    expect((await read(fx.execution.id)).status).toBe("succeeded");
    expect(await chargesFor(fx.execution.id)).toHaveLength(1);
    expect(await settlesFor(fx.execution.id)).toBe(1);
    expect(await usageRows(sql, fx.execution.id)).toEqual(rowsAfterFirst);
    expect(await sourceRows(sql, fx.execution.id)).toHaveLength(1);
    await expectNothingHeld(fx);
  });

  it("charges at most once however up to four writers of one terminal report interleave", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.array(fc.nat({ max: 20 }), { minLength: 4, maxLength: 4 }),
        async (writers, delays) => {
          const fx = await seed("running");
          const ingest = installFakeIngest(fx);
          ingest.read = () => json(report(fx, "done"));
          await serveManifest(fx, manifest());
          await Promise.all(
            Array.from({ length: writers }, async (_, index) => {
              await new Promise((resolve) => setTimeout(resolve, delays[index]));
              await pickUp(fx, [1], `writer-${index}`);
            }),
          );
          const row = await read(fx.execution.id);
          const sources = await sourceRows(sql, fx.execution.id);
          expect(await chargesFor(fx.execution.id)).toHaveLength(1);
          expect(await settlesFor(fx.execution.id)).toBe(1);
          expect(row).toMatchObject({ status: "succeeded", resultSourceVersionId: sources[0]!.id });
          expect(sources).toHaveLength(1);
          const rows = await usageRows(sql, fx.execution.id);
          expect(rows.filter((r) => r.source === "model")).toEqual(modelRows(fx.execution.id));
          expect(rows.filter((r) => r.source === "container")).toHaveLength(1);
        },
      ),
      { numRuns: 8 },
    );
  });
});

describe("the job lock", () => {
  it.each([
    { answers: [0], sources: 0, usage: 0, charges: 0 },
    { answers: [1, 0], sources: 1, usage: 0, charges: 0 },
    // The report's model row and container row; its interrupted call waits for a lookup.
    { answers: [1, 1, 0], sources: 1, usage: 2, charges: 0 },
    { answers: [1, 1, 1, 0], sources: 1, usage: 2, charges: 1 },
  ])("is checked before the source, the usage, the charge and the terminal transition (lock answers $answers)", async ({ answers, sources, usage, charges }) => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "done"));
    await serveManifest(fx, manifest());
    const job = jobFor(fx.execution.id, answers);
    await runTimelineExecution(asJob(job), TOKEN).catch(() => undefined);
    expect(await sourceRows(sql, fx.execution.id)).toHaveLength(sources);
    expect(await usageRows(sql, fx.execution.id)).toHaveLength(usage);
    expect(await chargesFor(fx.execution.id)).toHaveLength(charges);
    expect((await read(fx.execution.id)).status).toBe("running");
    expect(job.extendLock).toHaveBeenCalledTimes(answers.length);
    expect(job.extendLock.mock.calls.every(([token]) => token === TOKEN)).toBe(true);
  });
});

describe("an ingest Worker without web-animation execution", () => {
  /**
   * Assert the row ended as not available here, with nothing charged or released.
   * @param fx - The execution.
   * @param status - The terminal status the matrix gives this row.
   */
  async function expectFeatureDisabled(fx: ExecutionFixture, status: "failed" | "cancelled"): Promise<void> {
    const row = await read(fx.execution.id);
    expect(row.status).toBe(status);
    if (status === "failed") expect(row.failureReason).toBe("feature_disabled");
    expect(await chargesFor(fx.execution.id)).toEqual([]);
    expect(await usageRows(sql, fx.execution.id)).toEqual([]);
    await expectNothingHeld(fx);
  }

  it("fails the execution as feature_disabled when the submit answers 501", async () => {
    const fx = await seed("queued");
    const ingest = installFakeIngest(fx);
    ingest.submit = () => featureDisabled();
    await pickUp(fx);
    await expectFeatureDisabled(fx, "failed");
  });

  it("fails the execution as feature_disabled when the read answers 501", async () => {
    const fx = await seed("queued");
    const ingest: FakeIngest = installFakeIngest(fx);
    await pickUp(fx);
    ingest.read = () => featureDisabled();
    await pickUp(fx);
    await expectFeatureDisabled(fx, "failed");
  });

  it("fails the execution as feature_disabled without submitting when this deployment holds no key for its plan, logging the model and variables", async () => {
    initCore(process.env);
    try {
      const fx = await seed("queued");
      const ingest = installFakeIngest(fx);
      const model = getTimelineConfig().web_animation.model;
      await pickUp(fx);
      await expectFeatureDisabled(fx, "failed");
      expect(ingest.calls.filter((call) => call.route === "submit")).toEqual([]);
      const envVars = provider().llm.messagesPlan(model).candidates.map(({ keyEnv }) => keyEnv);
      expect(errorLogs()).toContainEqual(expect.objectContaining({
        executionId: fx.execution.id,
        envVars,
        reason: t("server.model.not_configured", { model, envVars: envVars.join(", ") }),
        msg: "timeline_model_not_configured",
      }));
    } finally {
      initCore(ENV);
    }
  });

  it("fails the execution as feature_disabled without submitting when this deployment has no public key to seal with", async () => {
    initCore({ ...ENV, INGEST_KEY_SEAL_PUBLIC_KEY: "" });
    try {
      const fx = await seed("queued");
      const ingest = installFakeIngest(fx);
      await pickUp(fx);
      await expectFeatureDisabled(fx, "failed");
      expect(ingest.calls.filter((call) => call.route === "submit")).toEqual([]);
      expect(errorLogs()).toContainEqual(expect.objectContaining({ executionId: fx.execution.id, msg: "timeline_key_seal_public_key_unset" }));
    } finally {
      initCore(ENV);
    }
  });

  it("fails the execution as feature_disabled without submitting when no upstream of its model takes a Messages call", async () => {
    const fx = await seed("queued");
    const ingest = installFakeIngest(fx);
    const model = getTimelineConfig().web_animation.model;
    vi.spyOn(provider().llm, "messagesPlan").mockImplementation(() => {
      throw new NoUpstreamAvailable(model, [{ upstream: "google", kind: "failed", failure: "takes no Messages request" }]);
    });
    await pickUp(fx);
    await expectFeatureDisabled(fx, "failed");
    expect(ingest.calls.filter((call) => call.route === "submit")).toEqual([]);
    expect(errorLogs()).toContainEqual(expect.objectContaining({ executionId: fx.execution.id, msg: "timeline_model_not_configured" }));
  });

  it("ends a cancelling execution when the cancel answers 501", async () => {
    const fx = await seed("cancelling");
    const ingest = installFakeIngest(fx);
    ingest.cancel = () => featureDisabled();
    ingest.read = () => featureDisabled();
    await pickUp(fx);
    // A failure on a cancelling row ends it cancelled (design §7.1 matrix, `timelineExecutionRepo.transition`).
    await expectFeatureDisabled(fx, "cancelled");
  });
});

describe("a call to the ingest Worker that fails", () => {
  // The transport already sent it as many times as it does; the row ends now and the user starts it again.
  it("fails the execution as internal on the first failed read, reading once and charging nothing", async () => {
    const fx = await seed("queued");
    const ingest = installFakeIngest(fx);
    await pickUp(fx);
    ingest.read = () => new Response("bad request", { status: 400 });
    const reads = ingest.calls.filter((call) => call.route === "read").length;

    const job = await pickUp(fx);

    const row = await read(fx.execution.id);
    expect(row.status).toBe("failed");
    expect(row.failureReason).toBe("internal");
    expect(ingest.calls.filter((call) => call.route === "read").length).toBe(reads + 1);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(await chargesFor(fx.execution.id)).toEqual([]);
  });

  /**
   * The cancels the stand-in Worker received.
   * @param ingest - The stand-in.
   * @returns Their calls.
   */
  function cancels(ingest: FakeIngest): IngestCall[] {
    return ingest.calls.filter((call) => call.route === "cancel");
  }

  /**
   * Answer the cancel with a report listing a completed call, noting the row's status when the cancel arrived.
   * @param fx - The execution.
   * @param ingest - The stand-in.
   * @param answer - What the cancel answers after the row is read.
   * @returns The statuses seen, one per cancel.
   */
  function noteStatusAtCancel(fx: ExecutionFixture, ingest: FakeIngest, answer: () => Response): string[] {
    const seen: string[] = [];
    ingest.cancel = async () => {
      seen.push((await read(fx.execution.id)).status);
      return answer();
    };
    return seen;
  }

  // inner#2072 design 4.8: the job may still be running in its container, so once the row is failed the pickup asks the
  // Worker once to stop it, with the deadline the server's cancel sends. What the job spent is not charged.
  it("fails a running execution whose read fails, then sends one cancel for its job, charging nothing", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => new Response("bad request", { status: 400 });
    const seen = noteStatusAtCancel(fx, ingest, () => json(report(fx, "cancelled", { calls: [CALLS.completed] })));

    const job = await pickUp(fx);

    expect(await read(fx.execution.id)).toMatchObject({ status: "failed", failureReason: "internal" });
    expect(cancels(ingest)).toEqual([
      expect.objectContaining({ jobId: `timeline:${fx.execution.id}`, body: { deadlineAt: Date.parse(fx.execution.deadlineAt) } }),
    ]);
    // The failure committed before the cancel was sent.
    expect(seen).toEqual(["failed"]);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(await chargesFor(fx.execution.id)).toEqual([]);
    expect(await usageRows(sql, fx.execution.id)).toEqual([]);
  });

  // The cancel relies on the transport's sends alone; one that still fails is logged and nothing sends it again.
  it("keeps the execution failed and logs a cancel that also fails, sending it no more", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => new Response("bad request", { status: 400 });
    noteStatusAtCancel(fx, ingest, () => new Response("bad request", { status: 400 }));

    const job = await pickUp(fx);

    expect(await read(fx.execution.id)).toMatchObject({ status: "failed", failureReason: "internal" });
    expect(cancels(ingest)).toHaveLength(1);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(errorLogs()).toContainEqual(expect.objectContaining({ executionId: fx.execution.id, msg: "web_animation_cancel_send_failed" }));
    expect(await chargesFor(fx.execution.id)).toEqual([]);
  });

  // A refused submit that is not a 503 may still have started the job, so it is cancelled like a failed read.
  it("fails an execution whose submit fails with other than 503, then sends one cancel for its job", async () => {
    const fx = await seed("queued");
    const ingest = installFakeIngest(fx);
    ingest.submit = () => new Response("bad request", { status: 400 });
    const seen = noteStatusAtCancel(fx, ingest, () => json(report(fx, "cancelled", { calls: [], container: null })));

    const job = await pickUp(fx);

    const row = await read(fx.execution.id);
    expect(row).toMatchObject({ status: "failed", failureReason: "internal" });
    expect(cancels(ingest)).toEqual([
      expect.objectContaining({ jobId: `timeline:${fx.execution.id}`, body: { deadlineAt: Date.parse(row.deadlineAt) } }),
    ]);
    expect(seen).toEqual(["failed"]);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(await chargesFor(fx.execution.id)).toEqual([]);
  });

  // The server already sent the cancel for a cancelling row; a failed read there ends it cancelled.
  it("cancels a cancelling execution whose read fails, sending no cancel of its own", async () => {
    const fx = await seed("cancelling");
    const ingest = installFakeIngest(fx);
    ingest.read = () => new Response("bad request", { status: 400 });

    const job = await pickUp(fx);

    expect((await read(fx.execution.id)).status).toBe("cancelled");
    expect(cancels(ingest)).toEqual([]);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(await chargesFor(fx.execution.id)).toEqual([]);
  });

  // The user cancels while the read is failing: the server sent that cancel, and the failure writes the row cancelled,
  // so the pickup decides from what it wrote and sends no cancel of its own.
  it("cancels a running execution the user cancels while its read fails, sending no cancel of its own", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = async () => {
      const cancelled = await timelineExecutionRepo.transition({ id: fx.execution.id, event: { type: "cancel" } });
      expect(cancelled.row.status).toBe("cancelling");
      return new Response("bad request", { status: 400 });
    };

    const job = await pickUp(fx);

    expect((await read(fx.execution.id)).status).toBe("cancelled");
    expect(cancels(ingest)).toEqual([]);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(await chargesFor(fx.execution.id)).toEqual([]);
  });

  // Only the submit route answers 503 for a container that could not start; a 503 on the read is the platform's, the
  // job may be running, so the failed row's job is asked once to stop.
  it("fails a running execution whose read is still answered 503, then sends one cancel for its job", async () => {
    const fx = await seed("running");
    const ingest = installFakeIngest(fx);
    ingest.read = () => new Response("service unavailable", { status: 503 });
    const seen = noteStatusAtCancel(fx, ingest, () => json(report(fx, "cancelled", { calls: [] })));

    const job = await pickUp(fx);

    expect(await read(fx.execution.id)).toMatchObject({ status: "failed", failureReason: "internal" });
    expect(cancels(ingest)).toEqual([
      expect.objectContaining({ jobId: `timeline:${fx.execution.id}`, body: { deadlineAt: Date.parse(fx.execution.deadlineAt) } }),
    ]);
    expect(seen).toEqual(["failed"]);
    expect(errorLogs()).toContainEqual(expect.objectContaining({ executionId: fx.execution.id, call: "read", msg: "web_animation_call_failed" }));
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(await chargesFor(fx.execution.id)).toEqual([]);
  });
});

describe("the original deadline", () => {
  // An ended report is the job's outcome whenever it is read: the user gets the animation the job finished.
  it("settles a done report found past the container path's end by its Manifest and succeeds", async () => {
    const fx = await seed("running");
    await sql`UPDATE timeline_executions SET deadline_at = now() - interval '1 hour' WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "done"));
    await serveManifest(fx, manifest());
    await pickUp(fx);
    const sources = await sourceRows(sql, fx.execution.id);
    expect(sources).toEqual([expectedSource(fx, getTimelineConfig().web_animation.font_set_version)]);
    expect(await read(fx.execution.id)).toMatchObject({ status: "succeeded", resultSourceVersionId: sources[0]!.id, fence: null });
    expect((await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model")).toEqual(modelRows(fx.execution.id));
    expect(await chargesFor(fx.execution.id)).toEqual([await expectedCharge(fx)]);
    expect(await settlesFor(fx.execution.id)).toBe(1);
    await expectNothingHeld(fx);
  });

  it.each([
    ["failed", "dsh_failed"],
    ["cancelled", "container_cancelled"],
  ] as const)("settles a %s report found past the container path's end by the report and fails as %s", async (state, reason) => {
    const fx = await seed("running");
    await sql`UPDATE timeline_executions SET deadline_at = now() - interval '1 hour' WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, state));
    await pickUp(fx);
    expect(await read(fx.execution.id)).toMatchObject({ status: "failed", failureReason: reason, resultSourceVersionId: null, fence: null });
    expect(await sourceRows(sql, fx.execution.id)).toEqual([]);
    expect((await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model")).toEqual(modelRows(fx.execution.id));
    expect(await chargesFor(fx.execution.id)).toEqual([await expectedCharge(fx)]);
    await expectNothingHeld(fx);
  });

  it("expires a running execution whose Worker holds no job past its deadline, submitting and charging nothing", async () => {
    const fx = await seed("running");
    await sql`UPDATE timeline_executions SET deadline_at = now() - interval '1 hour' WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    const job = await pickUp(fx);
    expect(ingest.calls.map((call) => call.route)).toEqual(["read"]);
    expect(await read(fx.execution.id)).toMatchObject({ status: "expired", fence: null });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(await usageRows(sql, fx.execution.id)).toEqual([]);
    expect(await chargesFor(fx.execution.id)).toEqual([]);
  });

  it("cancels a cancelling execution whose Worker holds no job past the container path's end, charging nothing", async () => {
    const fx = await seed("cancelling");
    await sql`UPDATE timeline_executions SET deadline_at = now() - interval '1 hour' WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    const job = await pickUp(fx);
    expect(ingest.calls.map((call) => call.route)).toEqual(["read"]);
    expect(await read(fx.execution.id)).toMatchObject({ status: "cancelled", fence: null });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(await chargesFor(fx.execution.id)).toEqual([]);
  });

  // The server's cancel commits between this pickup's read of the row and its terminal write: the user asked for the
  // cancel, so the row ends cancelled, and what the job spent is still recorded and charged.
  it("cancels a running execution the user cancels while its pickup expires it past the container path's end", async () => {
    const fx = await seed("running");
    await sql`UPDATE timeline_executions SET deadline_at = now() - interval '1 hour' WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    ingest.read = async () => {
      const cancelled = await timelineExecutionRepo.transition({ id: fx.execution.id, event: { type: "cancel" } });
      expect(cancelled.row.status).toBe("cancelling");
      return json(report(fx, "running"));
    };
    const job = await pickUp(fx);
    expect(ingest.calls.map((call) => call.route)).toEqual(["read"]);
    expect(await read(fx.execution.id)).toMatchObject({ status: "cancelled", fence: null });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect((await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model")).toEqual(modelRows(fx.execution.id));
    expect(await chargesFor(fx.execution.id)).toEqual([await expectedCharge(fx)]);
    await expectNothingHeld(fx);
  });

  // The Durable Object stops the job at its deadline and drains its calls; a job still going after that has expired.
  it("expires a job still running past the container path's end on one read, sending no cancel and settling what it spent", async () => {
    const fx = await seed("running");
    await sql`UPDATE timeline_executions SET deadline_at = now() - interval '1 hour' WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "running"));
    const job = await pickUp(fx);
    expect(ingest.calls.map((call) => call.route)).toEqual(["read"]);
    expect((await read(fx.execution.id)).status).toBe("expired");
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect((await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model")).toEqual(modelRows(fx.execution.id));
    expect(await chargesFor(fx.execution.id)).toEqual([await expectedCharge(fx)]);
    await expectNothingHeld(fx);
  });

  // The user asked for the cancel, so a job the Durable Object is still draining then ends as the cancel it is.
  it("settles a cancelling execution still stopping past the container path's end as cancelled, settling what it spent", async () => {
    const fx = await seed("cancelling");
    await sql`UPDATE timeline_executions SET deadline_at = now() - interval '1 hour' WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "stopping"));
    const job = await pickUp(fx);
    expect(ingest.calls.map((call) => call.route)).toEqual(["read"]);
    expect((await read(fx.execution.id)).status).toBe("cancelled");
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect((await usageRows(sql, fx.execution.id)).filter((r) => r.source === "model")).toEqual(modelRows(fx.execution.id));
    expect(await chargesFor(fx.execution.id)).toEqual([await expectedCharge(fx)]);
    await expectNothingHeld(fx);
  });

  it("leaves a running job alone within the drain past its deadline", async () => {
    const fx = await seed("running");
    await sql`UPDATE timeline_executions SET deadline_at = now() - interval '10 milliseconds' WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    ingest.read = () => json(report(fx, "running"));
    await pickUp(fx);
    expect(ingest.calls.map((call) => call.route)).toEqual(["read"]);
    expect(await read(fx.execution.id)).toMatchObject({ status: "running", attempt: 2 });
  });

  it("expires a queued execution past its deadline without submitting, releasing nothing", async () => {
    const fx = await seed("queued");
    await sql`UPDATE timeline_executions SET deadline_at = now() - interval '1 hour' WHERE id = ${fx.execution.id}`;
    const ingest = installFakeIngest(fx);
    await pickUp(fx);
    expect((await read(fx.execution.id)).status).toBe("expired");
    expect(ingest.calls.filter((call) => call.route === "submit")).toEqual([]);
    expect(await chargesFor(fx.execution.id)).toEqual([]);
    await expectNothingHeld(fx);
  });
});
