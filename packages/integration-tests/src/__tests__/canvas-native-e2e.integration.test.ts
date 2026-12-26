// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Integration test: BullMQ → worker.runTask → task-counts event → Collab task-listener → Yjs
 *
 * End-to-end test of the Phase 2 canvas-native flow with real infrastructure:
 *   - Real PostgreSQL (testcontainers): task rows, FK fixtures (user/project)
 *   - Real Redis (testcontainers): BullMQ queue + Redis Streams event bus
 *   - Real @breatic/core modules: taskService, DB schema
 *   - Real @breatic/collab: startTaskListener (consumer group, document lease)
 *   - In-process Hocuspocus: DirectConnection for Yjs doc pre-population + assertion
 *   - Mocked provider boundary: runContainerJob (synthetic), reached through the registry's container tool,
 *     answering with outputs registered in the ledger the way a real container's are
 *   - Mocked model-run boundary: runModelTask answers a vendor's output link; storing it is the worker's own
 *     output storage (inner#2072 design 4.7), driven for real against an ingest Worker double answered over `fetch`
 *     (Test 5): the ft_ create is checked against its ticket, and the instance's message is routed by the real
 *     pull-loop router
 *   - Mocked media-reading boundary: understandMediaAt supplies model text and reported cost
 *
 * What this catches that unit tests can't:
 *   - Queue name typos (worker listens on wrong queue)
 *   - Missing payload fields (job.data fields not reaching the handler)
 *   - Redis stream key mismatches (collab consumer reads wrong stream)
 *   - Yjs data path bugs (wrong Y.Map nesting, wrong field key)
 *   - FK constraint failures in DB fixture setup
 *
 * @see packages/collab/src/services/task-listener.ts
 * @see packages/worker/src/handlers.ts
 */

import { initConfiguredProvider } from "@breatic/integration-tests/provider";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  vi,
  inject,
} from "vitest";
import * as Y from "yjs";
import { Worker, Queue, type Job } from "bullmq";
import { Server } from "@hocuspocus/server";
import type { Hocuspocus } from "@hocuspocus/server";

// ── Mock `ai` BEFORE any other import ───────────────────────────────────────
//
// `ai` is stubbed: the real SDK is replaced with a double that reaches no
// network, so this suite needs no API key and the SDK stays out of its
// module graph. Of the four stubbed exports,
// @breatic/domain's agent modules import generateText, streamText and tool;
// the worker's prompt rewrite imports stepCountIs. @breatic/core imports none of
// them — it does not reach the SDK at all.

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  // tool() is used by @breatic/domain/agent/tools/* — return a minimal stub
  tool: (config: Record<string, unknown>) => config,
}));

// ── Mock the provider boundary BEFORE any worker/core module is imported ────
//
// Strategy:
//   1. The job names a container tool, so runMiniTool reaches runContainerJob
//   2. Mock runContainerJob → return values from a per-test controller object;
//      its outputs are registered media, as a real container's are once its
//      ingest report is filed (`registeredOutput` below)
//   3. A model run (inner#2072 design 4.7) calls no vendor: runModelTask answers the
//      link `modelCtrl.url`, which the worker's output storage stores
//   4. Everything else (DB, Redis, BullMQ, the ledger) is real
//
// runTask, taskService, publishNodeEvent, and the Collab consumer all run for real.

// Controller mutated per test to drive success / failure / multi-output scenarios
const providerCtrl = {
  mode: "success" as
    | "success"
    | "failure"
    | "multi"
    | "fail-once",
  outputs: [{ url: "https://oss/result.png", cover_url: "https://oss/thumb.png" }],
  error: new Error("Synthetic provider error"),
  // fail-once mode: first invocation throws (retryable), later ones succeed.
  calls: 0,
};

/** The media-reading boundary's answers and calls; settlement stays real. */
const readingCtrl: {
  text: string;
  costUsd: number;
  requests: Parameters<typeof domain.understandMediaAt>[0][];
} = { text: "", costUsd: 0, requests: [] };

// Must be hoisted before the module imports below
vi.mock("@worker/handlers/container/run-container-job.js", () => ({
  ContainerJobFailed: class ContainerJobFailed extends Error {},
  runContainerJob: async (): Promise<[Record<string, unknown>, number]> => [await syntheticRun(), 0],
}));

/**
 * What the synthetic container run answers this test with.
 * @returns The run's result.
 * @throws {Error} The controller's error, in the failing modes.
 */
async function syntheticRun(): Promise<Record<string, unknown>> {
  {
    if (providerCtrl.mode === "failure") {
      throw providerCtrl.error;
    }
    if (providerCtrl.mode === "fail-once") {
      providerCtrl.calls += 1;
      if (providerCtrl.calls === 1) throw providerCtrl.error;
    }
    return {
      outputs: providerCtrl.outputs.map((o) => ({
        url: o.url,
        cover_url: o.cover_url,
      })),
      cost: 0,
    };
  }
}

// The vendor's answer to a model run: one output link, nothing billed.
const modelCtrl = { url: "https://vendor.example/result.png" };
vi.mock("@worker/handlers/model-task.js", () => ({
  runModelTask: async () => ({ outputs: [{ kind: "url", url: modelCtrl.url }], costs: [], servedBy: "wavespeed", passedOverCosts: [] }),
  abandonedCosts: async () => ({ held: [], unanswered: false }),
}));

// Storage: the stub keeps a key→url map so `publicUrl(key)` answers with the
// object actually stored under that key.
const keyToUrl = new Map<string, string>();
let keySeq = 0;

vi.mock("@breatic/core", async (importOriginal) => {
  const orig = await importOriginal<typeof coreModule>();
  return {
    ...orig,
    getStorageAdapter: async () => {
      const adapter = await orig.getStorageAdapter();
      return {
        upload: async (key: string, _data: Buffer, _contentType: string) => {
          const url = `https://oss/uploaded/${key}`;
          keyToUrl.set(key, url);
          return url;
        },
        // Registered-output fixtures use the real adapter's URL format.
        keyFromUrl: (url: string) =>
          url.startsWith("https://oss/uploaded/")
            ? url.slice("https://oss/uploaded/".length)
            : adapter.keyFromUrl(url),
        publicUrl: (key: string) => keyToUrl.get(key) ?? `https://oss/${key}`,
      };
    },
    storageKey: () => `test/key-${++keySeq}.png`,
  };
});

// Only the media-reading boundary is replaced; everything else this suite
// reaches through `@breatic/domain` (the task service, the ledger, the
// node-task settle) stays real.
vi.mock("@breatic/domain", async (importOriginal) => {
  const orig = await importOriginal<typeof domain>();

  return {
    ...orig,
    understandMediaAt: async (
      request: Parameters<typeof orig.understandMediaAt>[0],
    ): ReturnType<typeof orig.understandMediaAt> => {
      readingCtrl.requests.push(request);
      request.onBilled({ state: "known", usd: readingCtrl.costUsd, source: "reported" }, "openrouter");
      const kind = request.items[0]?.ledgerType === "video/mp4" ? "video" : "audio";
      return {
        text: readingCtrl.text,
        finishReason: "stop",
        kind,
        kinds: [kind],
      };
    },
  };
});

// ── Import real modules AFTER mocks are registered ──────────────────────────
// NOTE: process.env is already set by test-utils/env.ts (setupFiles runs
// before test file evaluation). @breatic/core no longer reads process.env
// itself — it reads injected config via the env Proxy after initCore runs —
// so we call initCore(process.env) below before any real-core access (e.g.
// the `db` Proxy in waitForCondition). That is why initCore lives here and
// not in the shared setupFile.

import type * as coreModule from "@breatic/core";
import type * as domain from "@breatic/domain";
import { runTask } from "@worker/handlers/dispatch.js";
import type { TaskJobData } from "@worker/handlers/dispatch.js";
import { initCore, db as serviceDb, schema, createTestDb, createRedisClient, taskEventsStreamKey, type Redis } from "@breatic/core";
import { assetService, creditLotService, taskService } from "@breatic/domain";
import { startTaskListener } from "@collab/services/task-listener.js";
import type { GroupConsumer } from "@collab/services/stream-group-consumer.js";
import { holdRowedRun, openGenerationTasks, startRowedRun } from "@server/modules/task/generation-task.js";
import { canvasSpaceDocName, verifyUploadTicket, workflowInstanceId } from "@breatic/shared";
import { routeCompletion } from "@worker/completions/route-completion.js";
import { bodyToPlainText } from "@breatic/shared/canvas/text-body";
import { eq } from "drizzle-orm";
import crypto from "node:crypto";

initCore(process.env);
initConfiguredProvider();

// ── Infrastructure state ─────────────────────────────────────────────────────

let hocuspocus: Hocuspocus;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wsServer: any; // Server from @hocuspocus/server — typed as any to avoid circular type issues
// Persistent anchor connection: keeps the project canvas document loaded
// in Hocuspocus memory across seedNode/readNodeData calls.
// Hocuspocus unloads a document when the last connection closes, so any
// disconnect() in seedNode/readNodeData would lose all Y.Map state. The
// anchor connection prevents that by keeping the document resident.
let anchorConn: Awaited<ReturnType<Hocuspocus["openDirectConnection"]>> | null = null;
let taskConsumer: GroupConsumer;
let coordination: Redis;
let bullWorker: Worker<TaskJobData>;
let tasksQueue: Queue<TaskJobData>;
// Schema-bound Drizzle client built via @breatic/core's createTestDb — core
// is the single home of drizzle-orm, so `db` is fully typed against `schema`
// (no cross-package version-mismatch `any` cast needed).
let pgClient: ReturnType<typeof createTestDb>["client"];
let db: ReturnType<typeof createTestDb>["db"];

// Fixture IDs — inserted once, reused across all tests
const FIXTURE_USER_ID = "00000000-0000-0000-0000-000000000001";
const FIXTURE_PROJECT_ID = "00000000-0000-0000-0000-000000000002";
// v10: every project belongs to a Studio. Personal-Studio fixture so
// the FK on projects.studio_id can be satisfied alongside the
// existing user fixture.
const FIXTURE_STUDIO_ID = "00000000-0000-0000-0000-000000000003";
// v10 multi-doc: every task carries a spaceId; the worker writes back
// to `project-{pid}/canvas-{spaceId}`. Spaces have no PG table, so
// this is just a stable UUID we reuse across tasks in the test.
const FIXTURE_SPACE_ID = "00000000-0000-0000-0000-000000000004";

/**
 * A container output as it reaches the worker: a video already stored and
 * registered in the fixture studio, with the frame its media container cut
 * registered as its cover. The ledger, not the run, owns both.
 * @param name - What tells this output apart; its keys and hashes come from it.
 * @returns Its url and its cover's url, as a container run answers them.
 */
async function registeredOutput(name: string): Promise<{ url: string; cover_url: string }> {
  const core = await vi.importActual<typeof coreModule>("@breatic/core");
  const adapter = await core.getStorageAdapter();
  const hash = (input: string): string => crypto.createHash("sha256").update(input).digest("hex");
  const coverKey = `${name}_cover.png`;
  const { asset: cover } = await assetService.register({
    ownerStudioId: FIXTURE_STUDIO_ID,
    actingUserId: FIXTURE_USER_ID,
    contentHash: hash(`${name}-cover`),
    storageKey: coverKey,
    fileUrl: adapter.publicUrl(coverKey),
    sizeBytes: 100,
    mimeType: "image/png",
    kind: "image",
    source: "cover",
  });
  const key = `${name}.mp4`;
  const { asset } = await assetService.register({
    ownerStudioId: FIXTURE_STUDIO_ID,
    actingUserId: FIXTURE_USER_ID,
    contentHash: hash(name),
    storageKey: key,
    fileUrl: adapter.publicUrl(key),
    sizeBytes: 12345,
    mimeType: "video/mp4",
    kind: "video",
    source: "ai",
    coverAssetId: cover.id,
  });
  return { url: asset.fileUrl, cover_url: cover.fileUrl };
}
// ── Polling helpers ──────────────────────────────────────────────────────────

/**
 * Poll `checkFn` every 100 ms until it returns true or timeoutMs elapses.
 *
 * @throws Error with `label` if condition not met within timeoutMs
 */
async function waitForCondition(
  checkFn: () => Promise<boolean>,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await checkFn()) return;
    await new Promise<void>((r) => setTimeout(r, 100));
  }
  throw new Error(`Condition '${label}' not met within ${timeoutMs}ms`);
}

/**
 * Read the data Y.Map snapshot for a node from a live Hocuspocus document.
 *
 * Opens a DirectConnection, snapshots field→value pairs from the data Y.Map,
 * then disconnects. Returns null if the node or data map is absent.
 */
async function readNodeData(
  hp: Hocuspocus,
  docName: string,
  nodeId: string,
): Promise<Record<string, unknown> | null> {
  let result: Record<string, unknown> | null = null;
  const conn = await hp.openDirectConnection(docName, {
    context: { user: { id: "system" }, source: "test-assertion" },
  });
  try {
    await conn.transact((doc: Y.Doc) => {
      // v10 layout: nodesMap lives at the top level of the canvas-{sid}
      // doc, not nested under a `canvas` wrapper Map.
      const nodesMap = doc.getMap("nodesMap");
      const nodeMap = nodesMap.get(nodeId);
      if (!(nodeMap instanceof Y.Map)) return;
      const dataMap = nodeMap.get("data");
      if (!(dataMap instanceof Y.Map)) return;

      const snap: Record<string, unknown> = {};
      for (const [k, v] of dataMap.entries()) {
        // Flatten nested Y.Maps to plain objects for assertions
        snap[k] = v instanceof Y.Map ? Object.fromEntries(v.entries()) : v;
      }
      const body = dataMap.get("body");
      if (body instanceof Y.XmlFragment) snap["bodyText"] = bodyToPlainText(body);
      result = snap;
    });
  } finally {
    await conn.disconnect();
  }
  return result;
}

/**
 * Open the row this run will settle on each of its nodes.
 *
 * Production opens these when the request that starts a generation is
 * accepted; the worker settles the row for the node it just wrote and finds
 * nothing to settle without them. Same call the server route makes, so the
 * shape of the rows cannot drift from what the worker looks for.
 * @param taskId - The job every row points at.
 * @param nodeIds - The nodes this run writes to.
 * @param userId - Who started it.
 */
async function openTaskRows(
  taskId: string,
  nodeIds: string[],
  userId: string,
): Promise<void> {
  await openGenerationTasks({
    projectId: FIXTURE_PROJECT_ID,
    spaceId: FIXTURE_SPACE_ID,
    nodeIds,
    startedByUserId: userId,
    taskId,
    action: "mini_tool",
    label: "video.cut",
  });
}

/**
 * Whether a node's counts say nothing is running on it any more.
 *
 * The counts are the whole of what the document holds about tasks, so this is
 * how a settlement is observed: the worker's event has to travel the Redis
 * stream and the Collab consumer before it lands, and a task row reaching a
 * terminal status does not mean the node has heard about it yet.
 * @param data - A node's flattened `data` map.
 * @returns true once the node shows no running task.
 */
function settled(data: Record<string, unknown>): boolean {
  const counts = data["taskCounts"] as { running: number } | undefined;
  return counts !== undefined && counts.running === 0;
}

/**
 * Wait until a node's live data Y.Map satisfies `check`, then return the
 * snapshot. The task row reaching a terminal status does NOT mean the node is
 * settled — the worker's done/failed event still has to travel the Redis
 * stream → Collab consumer → Yjs leg, so asserting node state right after
 * waiting on the task status races that application (CI-observed flake
 * 2026-07-16: task `completed` but node still `handling` at read time).
 * Waiting on the node data itself removes the race; callers assert exact
 * values on the returned snapshot afterwards.
 */
async function waitForNodeData(
  hp: Hocuspocus,
  docName: string,
  nodeId: string,
  check: (data: Record<string, unknown>) => boolean,
  timeoutMs: number,
  label: string,
): Promise<Record<string, unknown>> {
  let last: Record<string, unknown> | null = null;
  await waitForCondition(
    async () => {
      last = await readNodeData(hp, docName, nodeId);
      return last != null && check(last);
    },
    timeoutMs,
    label,
  );
  return last!;
}

/**
 * Pre-populate a canvas node in a Hocuspocus document.
 *
 * Mirrors the v10 Yjs canvas structure:
 *   doc.getMap("nodesMap")[nodeId].data = Y.Map(dataFields)
 *
 * Every value is set EXACTLY as production does: the web data layer's
 * `buildDataMap` stores nested values (position, attachments)
 * as PLAIN objects/arrays inside the data Y.Map — never as nested Y.Maps.
 * The old harness converted nested objects to Y.Map, which diverged from
 * production and hid the gen-CAS's property reads from the real shape
 * (#1580 adversarial follow-up: harness must mirror production).
 * @param hp - The live collaboration server.
 * @param docName - The canvas document receiving the node.
 * @param nodeId - The new node's id.
 * @param dataFields - The fields stored on its data map.
 * @param nodeType - The canvas node's type.
 */
async function seedNode(
  hp: Hocuspocus,
  docName: string,
  nodeId: string,
  dataFields: Record<string, unknown>,
  nodeType = "image",
): Promise<void> {
  const conn = await hp.openDirectConnection(docName, {
    context: { user: { id: "system" }, source: "test-seed" },
  });
  try {
    await conn.transact((doc: Y.Doc) => {
      // v10 layout — nodesMap is the top-level Y.Map on the
      // canvas-{spaceId} doc.
      const nodesMap = doc.getMap("nodesMap");

      const dataMap = new Y.Map();
      for (const [k, v] of Object.entries(dataFields)) {
        dataMap.set(k, v);
      }

      const nodeMap = new Y.Map<unknown>([
        ["id", nodeId],
        ["type", nodeType],
        // Plain object, exactly like production addNode's map.set('position', ...).
        ["position", { x: 100, y: 200 }],
        ["data", dataMap],
      ]);

      nodesMap.set(nodeId, nodeMap);
    });
  } finally {
    await conn.disconnect();
  }
}

// ── beforeAll / afterAll ─────────────────────────────────────────────────────

beforeAll(async () => {
  const DATABASE_URL = inject("DATABASE_URL");
  const REDIS_QUEUE_URL = inject("REDIS_QUEUE_URL");
  const REDIS_STREAM_URL = inject("REDIS_STREAM_URL");

  // 1. DB connection for fixture insertion (separate pool from @breatic/core singleton)
  ({ db, client: pgClient } = createTestDb(DATABASE_URL));

  // 2. Insert FK fixture rows: user → studio → project + owner membership
  //    (v10: projects.studio_id NOT NULL + project_members owner row required
  //     for any later requireRole-gated route to admit the user).
  await db.insert(schema.users).values({
    id: FIXTURE_USER_ID,
    email: "integration-test@breatic.example",
    emailVerified: true,
  }).onConflictDoNothing();

  await db.insert(schema.studios).values({
    id: FIXTURE_STUDIO_ID,
    createdByUserId: FIXTURE_USER_ID,
    slug: "integration-test-studio",
    type: "personal",
    name: "Integration Test Studio",
  }).onConflictDoNothing();

  // Every studio has its admin; the running-task gate reads the limit from them.
  await db.insert(schema.studioMembers).values({
    studioId: FIXTURE_STUDIO_ID,
    userId: FIXTURE_USER_ID,
    role: "admin",
  }).onConflictDoNothing();

  await db.insert(schema.projects).values({
    id: FIXTURE_PROJECT_ID,
    studioId: FIXTURE_STUDIO_ID,
    createdByUserId: FIXTURE_USER_ID,
    name: "Integration Test Project",
    slug: "integration-test-project",
  }).onConflictDoNothing();

  await db.insert(schema.projectMembers).values({
    projectId: FIXTURE_PROJECT_ID,
    userId: FIXTURE_USER_ID,
    role: "owner",
    addedBy: null,
  }).onConflictDoNothing();

  // 3. Start in-process Hocuspocus — minimal config, no PG/Redis extensions.
  //    Documents are held in memory. DirectConnection works without a listening
  //    WebSocket port (port:0 = ephemeral, but we never connect via WebSocket).
  wsServer = new Server({
    port: 0,
    address: "127.0.0.1",
    quiet: true,
    extensions: [],
  });
  hocuspocus = wsServer.hocuspocus;
  await wsServer.listen();

  // Open a persistent anchor connection to the project canvas document so that
  // Hocuspocus never unloads it between seedNode / readNodeData calls.
  // (Hocuspocus unloads a doc when the last connection closes — without an anchor,
  // disconnect() in seedNode would erase all Y.Map state before readNodeData runs.)
  const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);
  anchorConn = await hocuspocus.openDirectConnection(docName, {
    context: { user: { id: "system" }, source: "test-anchor" },
  });

  // 4. Start Collab task-listener on the dev task-events stream
  //    (`taskEventsStreamKey()`, `${ENV}:stream:task-events`, ENV="dev").
  coordination = createRedisClient(inject("REDIS_COLLAB_URL"), { name: "itest-e2e-coord" });
  // Every file in this package shares one Redis. The listener's group starts
  // at the head of the stream, so events an earlier file appended for Spaces
  // no document here hands over (Timeline executions) would hold its slots
  // while this file's events wait; start from an empty stream instead.
  const streamClient = createRedisClient(REDIS_STREAM_URL, { name: "itest-e2e-stream-reset" });
  await streamClient.del(taskEventsStreamKey());
  await streamClient.quit();
  taskConsumer = startTaskListener({
    hocuspocus,
    streamUrl: REDIS_STREAM_URL,
    streamKey: taskEventsStreamKey(),
    legacyCursorKey: "dev:collab:task-events:last-id",
    keyPrefix: "dev",
    instanceId: "itest-e2e",
    coordination,
    settings: {
      maxHeld: 128,
      blockMs: 100,
      leaseRetryMs: 50,
      claimIntervalMs: 15_000,
      claimIdleMs: 60_000,
      retryMinMs: 50,
      retryMaxMs: 200,
      maxFailures: 3,
      stopDeadlineMs: 2000,
      forgetIdleConsumerMs: 24 * 60 * 60 * 1000,
      keyConcurrency: 4,
      docLeaseMs: 30_000,
      handoffPollMs: 20,
      handoffWaitMs: 200,
    },
    // A canvas run: no 3D part picture is refused here.
    settleSceneLook: async () => undefined,
    publishEvent: async () => undefined,
  });


  // 5. Start BullMQ Worker calling runTask — same setup as worker/src/index.ts
  const queueUrl = new URL(REDIS_QUEUE_URL);
  const bullConnection = {
    host: queueUrl.hostname,
    port: Number(queueUrl.port) || 6379,
    db: Number(queueUrl.pathname.slice(1)) || 0,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };

  bullWorker = new Worker<TaskJobData>("tasks", runTask, {
    connection: bullConnection,
    concurrency: 1,
    lockDuration: 30_000,
    // Only 1 attempt so failure tests resolve quickly
    settings: { backoffStrategy: () => 500 },
  });

  // 6. Queue for submitting test jobs
  tasksQueue = new Queue<TaskJobData>("tasks", { connection: bullConnection });

  // Wait for the worker to signal readiness (or settle after 500ms)
  await new Promise<void>((resolve) => {
    bullWorker.on("ready", resolve);
    setTimeout(resolve, 500);
  });
}, 120_000);

afterAll(async () => {
  await tasksQueue.close();
  await bullWorker.close(true); // force close to avoid waiting for active jobs
  await taskConsumer.stop();
  await coordination.quit();
  // Close anchor connection before destroying wsServer
  if (anchorConn) await anchorConn.disconnect();
  // Destroy via wsServer (Server wrapper) — hocuspocus (core) has no .destroy()
  await wsServer.destroy();
  await pgClient.end();
}, 60_000);

// ── Tests ────────────────────────────────────────────────────────────────────

describe("canvas-native flow: BullMQ → runTask → Redis stream → Collab → Yjs", () => {

  /**
   * Test 1 — Success path: handling → idle
   *
   * Invariants:
   *   - state becomes 'idle'
   *   - content is set to the provider URL
   *   - coverUrl is set
   *   - the node's counts show the task finished
   *   - errorMessage is absent
   */
  it("Test 1: success path — content+coverUrl written, the node's task done", async () => {
    const nodeId = crypto.randomUUID();
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);

    providerCtrl.mode = "success";
    const output = await registeredOutput("result-t1");
    providerCtrl.outputs = [output];

    await seedNode(hocuspocus, docName, nodeId, {
      name: "Success Node",
      attachments: [],
    });

    // Verify the seed took effect
    const seeded = await readNodeData(hocuspocus, docName, nodeId);
    expect(seeded?.["name"]).toBe("Success Node");

    // Insert task DB row
    const [taskRow] = await db.insert(schema.tasks).values({
      userId: FIXTURE_USER_ID,
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      taskType: "image",
      mode: "append",
      source: "mini_tool",
      params: {},
    }).returning();
    const taskId = taskRow!.id;
    await openTaskRows(taskId, [nodeId], FIXTURE_USER_ID);

    // Enqueue job with full Phase 2 payload shape
    await tasksQueue.add("run-task", {
      taskId,
      taskType: "image",
      userId: FIXTURE_USER_ID,
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      source: "mini_tool",
      toolId: "video.cut",
      sourceKey: "video/source.mp4",
      params: {},
      targetNodeIds: [nodeId],
      mode: "append" as const,
    }, { attempts: 1 });

    // Wait for task to complete in DB
    await waitForCondition(
      async () => {
        const t = await taskService.getByIdInternal(taskId);
        return t?.status === "completed";
      },
      30_000,
      `task ${taskId} completed`,
    );

    // Wait for Yjs node to reflect the result
    await waitForCondition(
      async () => {
        const d = await readNodeData(hocuspocus, docName, nodeId);
        return d != null && settled(d) && typeof d["content"] === "string";
      },
      5_000,
      `node ${nodeId} state=idle with content`,
    );

    const data = await readNodeData(hocuspocus, docName, nodeId);
    expect(data).not.toBeNull();
    // The counts are what the node holds about tasks, and this run finished.
    expect(data!["taskCounts"]).toEqual({
      running: 0,
      waiting: 0,
      done: 1,
      failed: 0,
      expired: 0,
    });
    // Content fields
    expect(data!["content"]).toBe(output.url);
    expect(data!["coverUrl"]).toBe(output.cover_url);
    // Completing is billing: the row is marked billed in the same step that
    // marks it completed (inner#977 removed the write that sat just before it).
    expect((await taskService.getByIdInternal(taskId))?.billedAt).not.toBeNull();
  });

  /**
   * Test 1b — Billed-redelivery (#1618 crash-window closure / hole ②)
   *
   * A task billed on a prior run whose Worker crashed between billing and
   * the Stage-4 node_history record. On redelivery the re-entry guard's
   * "already billed" branch re-emits the stored result AND (post-#1618)
   * re-records node_history exactly once — so a billed result is always
   * recoverable from history, no matter which failure path.
   *
   * RED before #1618: case (a) re-emits but never records → 0 history rows.
   */
  it("Test 1b: billed-redelivery re-records node_history exactly once (#1618 hole ②)", async () => {
    const nodeId = crypto.randomUUID();
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);

    // The crashed run left the node handling with a live lease at gen 1.
    await seedNode(hocuspocus, docName, nodeId, {
      name: "Redeliver Node",
      attachments: [],
    });

    // Admit the original task, open its node row, then persist the prior
    // run's billed result without a node_history row (before Stage 4).
    const [taskRow] = await db.insert(schema.tasks).values({
      userId: FIXTURE_USER_ID,
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      taskType: "image",
      mode: "append",
      source: "mini_tool",
      params: {},
      status: "pending",
    }).returning();
    const taskId = taskRow!.id;
    await openTaskRows(taskId, [nodeId], FIXTURE_USER_ID);
    // The original admission opened the node row before the prior run billed.
    const openedRows = await db.select().from(schema.nodeTasks).where(eq(schema.nodeTasks.taskId, taskId));
    expect(openedRows).toHaveLength(1);
    expect(openedRows[0]!.status).toBe("running");
    await db.update(schema.tasks).set({
      status: "completed",
      billedAt: new Date(),
      billedCredits: 3,
      creditsUsed: 3,
      result: { model: "resolved-model-t1b", cost: 0.05, outputs: [{ url: "https://oss/billed-redeliver.png", cover_url: "https://oss/thumb-1b.png" }] },
    }).where(eq(schema.tasks.id, taskId));

    await tasksQueue.add("run-task", {
      taskId,
      taskType: "image",
      userId: FIXTURE_USER_ID,
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      source: "mini_tool",
      toolId: "video.cut",
      sourceKey: "video/source.mp4",
      params: {},
      targetNodeIds: [nodeId],
      mode: "append" as const,
    }, { attempts: 1 });

    // Wait for the case-(a) re-emit to reach the node (proof the redelivery
    // was processed) — gen 1 matches the live lease so it lands.
    await waitForCondition(
      async () => {
        const d = await readNodeData(hocuspocus, docName, nodeId);
        return d?.["content"] === "https://oss/billed-redeliver.png";
      },
      30_000,
      `case-a re-emit landed for ${taskId}`,
    );

    // The same billed-redelivery path re-records node_history exactly once.
    const rows = await db
      .select()
      .from(schema.nodeHistory)
      .where(eq(schema.nodeHistory.taskId, taskId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("success");
    expect(rows[0]!.entryType).toBe("generation");
    expect(rows[0]!.content).toBe("https://oss/billed-redeliver.png");
    // #1618 ②: metadata parity — case a reads the resolved model from the
    // persisted task result, matching what Stage 4 would have recorded (not
    // the raw job payload / charged credits).
    expect((rows[0]!.metadata as { model?: string }).model).toBe("resolved-model-t1b");
  });

  /**
   * Test 2 — Failure path: handling → idle + errorMessage
   *
   * Invariants:
   *   - state becomes 'idle'
   *   - errorMessage is set and non-empty
   *   - content is NOT touched (retains its prior value if any, or absent if absent)
   *   - the node's counts show the task failed
   */
  it("Test 2: failure path — state=idle, errorMessage set, content unchanged", async () => {
    const nodeId = crypto.randomUUID();
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);

    providerCtrl.mode = "failure";
    providerCtrl.error = new Error("Synthetic AIGC provider error for test 2");

    // Seed with existing content — must remain untouched after failure
    await seedNode(hocuspocus, docName, nodeId, {
      name: "Failure Node",
      content: "https://oss/prior-content.png",
      attachments: [],
    });

    const [taskRow] = await db.insert(schema.tasks).values({
      userId: FIXTURE_USER_ID,
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      taskType: "image",
      mode: "append",
      source: "mini_tool",
      params: {},
    }).returning();
    const taskId = taskRow!.id;
    await openTaskRows(taskId, [nodeId], FIXTURE_USER_ID);

    await tasksQueue.add("run-task", {
      taskId,
      taskType: "image",
      userId: FIXTURE_USER_ID,
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      source: "mini_tool",
      toolId: "video.cut",
      sourceKey: "video/source.mp4",
      params: {},
      targetNodeIds: [nodeId],
      mode: "append" as const,
    }, { attempts: 1 }); // 1 attempt so it fails fast without retries

    // Wait for task DB status → failed
    await waitForCondition(
      async () => {
        const t = await taskService.getByIdInternal(taskId);
        return t?.status === "failed";
      },
      30_000,
      `task ${taskId} failed`,
    );

    // Wait for Yjs to reflect the failure
    await waitForCondition(
      async () => {
        const d = await readNodeData(hocuspocus, docName, nodeId);
        return d != null && settled(d);
      },
      5_000,
      `node ${nodeId} state=idle with errorMessage`,
    );

    const data = await readNodeData(hocuspocus, docName, nodeId);
    expect(data).not.toBeNull();
    expect(data!["taskCounts"]).toEqual({
      running: 0,
      waiting: 0,
      done: 0,
      failed: 1,
      expired: 0,
    });
    // Prior content must NOT be overwritten by the failure path
    expect(data!["content"]).toBe("https://oss/prior-content.png");

    // What went wrong is on the task row, which is where the user reads it.
    const [row] = await db
      .select()
      .from(schema.nodeTasks)
      .where(eq(schema.nodeTasks.nodeId, nodeId));
    expect(row!.status).toBe("failed");
    expect((row!.errorMessage ?? "").length).toBeGreaterThan(0);
  });

  /**
   * Test 2b — Retryable failure then success (#1580 adversarial fix:
   * "retryable close self-fences the retry")
   *
   * Attempt 1's provider call throws (retryable — attempts: 2), attempt 2
   * succeeds. The worker must NOT emit the failure lease-close on the
   * non-terminal attempt; the node keeps its live lease, so the successful
   * retry's done write-back passes the gen CAS and lands.
   *
   * Invariants:
   *   - node ends state=idle with the SUCCESS content (not stuck on error)
   *   - errorMessage is cleared (success write-back carries errorMessage:null)
   *   - the node's counts show one finished task
   */
  it("Test 2b: retryable failure then success — retry's result lands (no self-fencing)", async () => {
    const nodeId = crypto.randomUUID();
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);

    providerCtrl.mode = "fail-once";
    providerCtrl.calls = 0;
    providerCtrl.error = new Error("Synthetic transient provider error (attempt 1)");
    const output = await registeredOutput("result-t2b-retry");
    providerCtrl.outputs = [output];

    await seedNode(hocuspocus, docName, nodeId, {
      name: "Retry Node",
      attachments: [],
    });

    const [taskRow] = await db.insert(schema.tasks).values({
      userId: FIXTURE_USER_ID,
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      taskType: "image",
      mode: "append",
      source: "mini_tool",
      params: {},
    }).returning();
    const taskId = taskRow!.id;
    await openTaskRows(taskId, [nodeId], FIXTURE_USER_ID);

    await tasksQueue.add("run-task", {
      taskId,
      taskType: "image",
      userId: FIXTURE_USER_ID,
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      source: "mini_tool",
      toolId: "video.cut",
      sourceKey: "video/source.mp4",
      params: {},
      targetNodeIds: [nodeId],
      mode: "append" as const,
      // 2 attempts with minimal backoff so the retry runs inside the test window.
    }, { attempts: 2, backoff: { type: "fixed" as const, delay: 100 } });

    await waitForCondition(
      async () => {
        const t = await taskService.getByIdInternal(taskId);
        return t?.status === "completed";
      },
      30_000,
      `task ${taskId} completed after retry`,
    );

    await waitForCondition(
      async () => {
        const data = await readNodeData(hocuspocus, docName, nodeId);
        return (
          data != null &&
          settled(data) &&
          data["content"] === output.url
        );
      },
      30_000,
      `node ${nodeId} received the retry's content`,
    );

    const data = await readNodeData(hocuspocus, docName, nodeId);
    expect(data!["content"]).toBe(output.url);
    // One row, settled once: the non-terminal attempt must not have settled
    // anything, or the retry would have had nothing left to land on.
    expect(data!["taskCounts"]).toEqual({
      running: 0,
      waiting: 0,
      done: 1,
      failed: 0,
      expired: 0,
    });
  });

  /**
   * Test 3 — Multi-output fanout: 1 task → N nodes
   *
   * Invariants:
   *   - All N nodes transition to state=idle
   *   - Each node has the URL from its corresponding output slot (index-aligned)
   *   - each node's counts show its own task finished
   */
  it("Test 3: multi-output fanout — 3 nodes each receive their distinct content URL", async () => {
    const nodeIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);

    providerCtrl.mode = "multi";
    providerCtrl.outputs = [
      await registeredOutput("fanout-1"),
      await registeredOutput("fanout-2"),
      await registeredOutput("fanout-3"),
    ];

    // Seed all 3 nodes
    for (const nodeId of nodeIds) {
      await seedNode(hocuspocus, docName, nodeId, {
        name: `Fanout Node ${nodeId}`,
        attachments: [],
      });
    }

    const [taskRow] = await db.insert(schema.tasks).values({
      userId: FIXTURE_USER_ID,
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      taskType: "image",
      mode: "append",
      source: "mini_tool",
      params: {},
    }).returning();
    const taskId = taskRow!.id;
    await openTaskRows(taskId, nodeIds, FIXTURE_USER_ID);

    await tasksQueue.add("run-task", {
      taskId,
      taskType: "image",
      userId: FIXTURE_USER_ID,
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      source: "mini_tool",
      toolId: "video.cut",
      sourceKey: "video/source.mp4",
      params: {},
      targetNodeIds: nodeIds,
      mode: "append" as const,
    }, { attempts: 1 });

    // Wait for task to complete
    await waitForCondition(
      async () => {
        const t = await taskService.getByIdInternal(taskId);
        return t?.status === "completed";
      },
      30_000,
      `task ${taskId} completed (fanout)`,
    );

    // Wait for all 3 nodes to be idle with content
    await waitForCondition(
      async () => {
        const checks = await Promise.all(
          nodeIds.map(async (id) => {
            const d = await readNodeData(hocuspocus, docName, id);
            return d != null && settled(d) && typeof d["content"] === "string";
          }),
        );
        return checks.every(Boolean);
      },
      5_000,
      "all 3 fanout nodes state=idle with content",
    );

    // Assert each node has the index-aligned URL
    for (let i = 0; i < nodeIds.length; i++) {
      const data = await readNodeData(hocuspocus, docName, nodeIds[i]!);
      expect(data).not.toBeNull();
      expect(data!["taskCounts"]).toEqual({
        running: 0,
        waiting: 0,
        done: 1,
        failed: 0,
        expired: 0,
      });
      expect(data!["content"]).toBe(providerCtrl.outputs[i]!.url);
      expect(data!["coverUrl"]).toBe(providerCtrl.outputs[i]!.cover_url);
    }
  });

  // ── Asset-layer hardening (adversarial holes #4 / #1 / #2) ──────────────

  /**
   * Drive one successful-provider generation end to end: seed the node,
   * insert the task row, and enqueue the job. Returns the task id so the
   * caller can await completion / inspect billing.
   * @param opts - Generation parameters.
   * @param opts.nodeId - Target canvas node id.
   * @param opts.url - Provider output URL.
   * @param opts.userId - Acting user (defaults to the studio-owning fixture).
   * @returns The inserted task's id.
   */
  async function runGeneration(opts: {
    nodeId: string;
    url: string;
    userId?: string;
  }): Promise<string> {
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);
    const userId = opts.userId ?? FIXTURE_USER_ID;
    providerCtrl.mode = "success";
    providerCtrl.outputs = [{ url: opts.url, cover_url: "" }];
    await seedNode(hocuspocus, docName, opts.nodeId, {
      name: "Gen Node",
      attachments: [],
    });
    const [taskRow] = await db
      .insert(schema.tasks)
      .values({
        userId,
        projectId: FIXTURE_PROJECT_ID,
        spaceId: FIXTURE_SPACE_ID,
        taskType: "image",
        mode: "append",
        source: "mini_tool",
        params: {},
      })
      .returning();
    const taskId = taskRow!.id;
    await openTaskRows(taskId, [opts.nodeId], userId);
    await tasksQueue.add(
      "run-task",
      {
        taskId,
        taskType: "image",
        userId,
        projectId: FIXTURE_PROJECT_ID,
        spaceId: FIXTURE_SPACE_ID,
        source: "mini_tool",
        toolId: "video.cut",
      sourceKey: "video/source.mp4",
        params: {},
        targetNodeIds: [opts.nodeId],
        mode: "append" as const,
      },
      { attempts: 1 },
    );
    return taskId;
  }

  it("Test 4 (asset #4): a primary-output re-host failure fails the task and does NOT bill", async () => {
    const nodeId = crypto.randomUUID();
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);
    // A run's outputs are stored and registered before they reach the worker;
    // one at an address that is not ours cannot be filed, so it fails the task.
    const tempUrl = "https://cdn.tmp/expiring-t4.png";

    const taskId = await runGeneration({ nodeId, url: tempUrl });

    await waitForCondition(
      async () => {
        const t = await taskService.getByIdInternal(taskId);
        return t?.status === "failed";
      },
      30_000,
      `task ${taskId} failed on persist failure`,
    );

    // CRITICAL: a persist failure must NOT bill (user decision 2026-07-04).
    const [t] = await db
      .select()
      .from(schema.tasks)
      .where(eq(schema.tasks.id, taskId));
    expect(t!.status).toBe("failed");
    expect(t!.billedAt).toBeNull();

    // The node ends idle with an error, NOT pointing at the expiring temp URL.
    // Wait on the NODE (not just the task row) — the failed event's Redis →
    // Collab → Yjs application lands after the task status flips.
    const data = await waitForNodeData(
      hocuspocus,
      docName,
      nodeId,
      settled,
      10_000,
      `node ${nodeId} idle after persist failure`,
    );
    expect(data["taskCounts"]).toMatchObject({ running: 0, failed: 1 });
    expect(data["content"]).not.toBe(tempUrl);
  });

  /**
   * Run one image generation whose vendor answers `url`; the worker stores the
   * output and registers it (inner#2072 design 4.7).
   * @param nodeId - Target canvas node id.
   * @param url - The vendor's output link.
   * @returns The task's id.
   */
  async function runModelGeneration(nodeId: string, url: string): Promise<string> {
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);
    await seedNode(hocuspocus, docName, nodeId, { name: "Gen Node", attachments: [] });
    const [taskRow] = await db
      .insert(schema.tasks)
      .values({
        userId: FIXTURE_USER_ID,
        projectId: FIXTURE_PROJECT_ID,
        spaceId: FIXTURE_SPACE_ID,
        taskType: "image",
        mode: "append",
        model: "nano-banana-2",
        params: { prompt: "a cat" },
      })
      .returning();
    const taskId = taskRow!.id;
    await openGenerationTasks({
      projectId: FIXTURE_PROJECT_ID,
      spaceId: FIXTURE_SPACE_ID,
      nodeIds: [nodeId],
      startedByUserId: FIXTURE_USER_ID,
      taskId,
      action: "generate",
      label: "nano-banana-2",
    });
    modelCtrl.url = url;
    await tasksQueue.add(
      "run-task",
      {
        taskId,
        taskType: "image",
        userId: FIXTURE_USER_ID,
        projectId: FIXTURE_PROJECT_ID,
        spaceId: FIXTURE_SPACE_ID,
        params: { prompt: "a cat" },
        model: "nano-banana-2",
        targetNodeIds: [nodeId],
        mode: "append" as const,
      },
      { attempts: 1 },
    );
    return taskId;
  }

  /**
   * Answer the ingest Worker's ft_ route in this process (inner#2072 design 4.7), as
   * `url-ingest-worker.integration.test.ts` doubles it: each create is checked
   * against its signed ticket and remembered with the waiter it names, and
   * nothing is written; the test plays the instance's completion message.
   * @returns The instances created, by the storage key their ticket names.
   */
  function stubIngestFetch(): Map<string, { waiter: unknown; contentType: string; url: unknown }> {
    const created = new Map<string, { waiter: unknown; contentType: string; url: unknown }>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
        const path = new URL(String(input)).pathname;
        if ((init.method ?? "GET") === "POST" && path === "/workflows/ft") {
          const ticket = new Headers(init.headers).get("x-upload-ticket") ?? "";
          const read = await verifyUploadTicket(ticket, process.env.INGEST_SHARED_SECRET ?? "", Date.now());
          if (!read.ok) return new Response("bad ticket", { status: 401 });
          const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
          created.set(read.payload.storageKey, { waiter: body.waiter, contentType: read.payload.contentType, url: body.url });
          return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(`no route ${path}`, { status: 404 });
      }),
    );
    return created;
  }

  /**
   * Route the `fetch_finished` message an ft_ instance writes once its object
   * landed, as the worker's pull loop does, until the router acknowledges it:
   * it registers the object and promotes the generation job the waiter names.
   * @param storageKey - The grant the instance stored into.
   * @param made - What the create named.
   * @param made.waiter - The job waiting on it.
   * @param made.contentType - The type its ticket declared.
   * @param sha256 - The hash of the bytes that landed.
   */
  async function deliverFetched(storageKey: string, made: { waiter: unknown; contentType: string }, sha256: string): Promise<void> {
    const message = {
      kind: "fetch_finished",
      objectId: storageKey,
      source: await workflowInstanceId("ft", storageKey),
      waiter: made.waiter,
      status: "done",
      report: { storageKey, sha256, sizeBytes: 2048, contentType: made.contentType, width: 64, height: 64 },
    };
    const jobs = { getJob: async (_queue: string, jobId: string) => tasksQueue.getJob(jobId), enqueueSettlement: async () => undefined };
    await waitForCondition(async () => (await routeCompletion(message, jobs)).ack, 30_000, `message for ${storageKey} acknowledged`);
  }

  /**
   * Wait for the one ft_ instance a generation creates for its output, after
   * the vendor answered and its grant was opened.
   * @param created - The instances created so far.
   * @param before - The keys created before this generation.
   * @returns Its storage key and what the create named.
   */
  async function createdFor(
    created: Map<string, { waiter: unknown; contentType: string; url: unknown }>,
    before: ReadonlySet<string>,
  ): Promise<[string, { waiter: unknown; contentType: string; url: unknown }]> {
    await waitForCondition(async () => [...created.keys()].some((key) => !before.has(key)), 30_000, "the output's ft_ instance created");
    return [...created.entries()].find(([key]) => !before.has(key))!;
  }

  it("Test 5 (asset #1): a within-studio dedup hit collapses to one registry row AND reconciles the node to that row's canonical (§0 rule 2)", async () => {
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);
    // Two vendor links serving the same bytes: the objects their ft_ instances
    // store hash the same (a genuine dedup).
    const nodeA = crypto.randomUUID();
    const nodeB = crypto.randomUUID();
    const urlA = "https://vendor.example/dedup-first-t5.png";
    const urlB = "https://vendor.example/dedup-second-t5.png";
    const sha256 = crypto.randomBytes(32).toString("hex");
    const created = stubIngestFetch();
    try {
      // First gen: the worker writes the vendor-returned fact, opens the
      // output's grant, creates its ft_ instance naming the job as waiter and
      // sleeps; the instance's message registers the object and wakes the job,
      // which bills and delivers.
      const taskA = await runModelGeneration(nodeA, urlA);
      const [keyA, madeA] = await createdFor(created, new Set());
      expect(madeA).toMatchObject({ url: urlA, contentType: "image/png", waiter: { queue: "tasks" } });
      expect((await taskService.getByIdInternal(taskA))?.status).toBe("running");
      await deliverFetched(keyA, madeA, sha256);
      await waitForCondition(
        async () => (await taskService.getByIdInternal(taskA))?.status === "completed",
        30_000,
        `task ${taskA} (first dedup gen) completed`,
      );
      const firstData = await waitForNodeData(
        hocuspocus,
        docName,
        nodeA,
        settled,
        10_000,
        "first dedup node idle",
      );
      const [rowA] = await db
        .select()
        .from(schema.studioAssets)
        .where(eq(schema.studioAssets.generationTaskId, taskA));
      const canonical = rowA!.fileUrl;
      expect(rowA!.storageKey).toBe(keyA);
      expect(firstData["content"]).toBe(canonical);

      // Second gen: same content hash, its OWN storage key → the registry
      // dedups to the FIRST row (usage counted once) and the second upload's own
      // key becomes an orphan with no live row. The node must therefore be
      // RECONCILED to the winning row's canonical (§0 rule 2 / §4.4) — pinning
      // its own key would 404 once the offline GC (§7) reclaims it.
      const taskB = await runModelGeneration(nodeB, urlB);
      const [keyB, madeB] = await createdFor(created, new Set([keyA]));
      expect(keyB).not.toBe(keyA);
      await deliverFetched(keyB, madeB, sha256);
      await waitForCondition(
        async () => (await taskService.getByIdInternal(taskB))?.status === "completed",
        30_000,
        `task ${taskB} (second dedup gen) completed`,
      );
      await waitForCondition(
        async () => {
          const d = await readNodeData(hocuspocus, docName, nodeB);
          return d != null && settled(d) && typeof d["content"] === "string";
        },
        5_000,
        "second dedup node idle with content",
      );

      const secondData = await readNodeData(hocuspocus, docName, nodeB);
      // RECONCILED to the surviving row's object — NOT its own orphaned upload.
      expect(secondData!["content"]).toBe(canonical);
      // Registry collapsed to exactly one row for the shared content hash.
      const rows = await db
        .select()
        .from(schema.studioAssets)
        .where(eq(schema.studioAssets.studioId, FIXTURE_STUDIO_ID));
      expect(rows.filter((r) => r.fileUrl === canonical).length).toBe(1);
      expect(rows.filter((r) => r.generationTaskId === taskB).length).toBe(0);
      // Each generation charged once, from its fact, after its output registered.
      const [billedA] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskA));
      const [billedB] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskB));
      expect(billedA!.billedAt).not.toBeNull();
      expect(billedB!.billedAt).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Test 6 (asset #2): a node-bound generation whose registration FAILS is fail-closed (no charge, no orphan node key)", async () => {
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);
    const nodeId = crypto.randomUUID();
    // Registered as a real container output is, so what fails is accepting it
    // into the soft-deleted Project, not the address.
    const { url } = await registeredOutput("register-fail-t6");

    // TRIGGER (changed by #1839, assertions unchanged): make the PRIMARY node
    // output's registration throw. Attribution now resolves from the project
    // alone, so a SOFT-DELETED project is what makes resolveOwnerStudioId
    // throw NotFoundError. The previous trigger — "acting user has no personal
    // studio" — became unreachable when that branch was removed, but the
    // invariant it guarded is unchanged and still needs a real-PG e2e:
    // per #1826 §0 rule 3 (node-bound register fail-closed) the task FAILS
    // with NO charge rather than pinning the node to an unregistered key
    // (which the offline GC would later delete → 404).
    await db
      .update(schema.projects)
      .set({ deletedAt: new Date() })
      .where(eq(schema.projects.id, FIXTURE_PROJECT_ID));
    try {
      const taskId = await runGeneration({ nodeId, url });

      await waitForCondition(
        async () =>
          (await taskService.getByIdInternal(taskId))?.status === "failed",
        30_000,
        `task ${taskId} (register-failure) failed fail-closed`,
      );

      // CRITICAL: a fail-closed register failure must NOT bill (§0 rule 3
      // reuses the persist-failure terminal path — no charge, mirrors Test 4).
      const [t] = await db
        .select()
        .from(schema.tasks)
        .where(eq(schema.tasks.id, taskId));
      expect(t!.status).toBe("failed");
      expect(t!.billedAt).toBeNull();

      // The node ends idle with an error and is NOT pinned to the unregistered
      // key — no live studio_assets row would ever back it.
      const data = await waitForNodeData(
        hocuspocus,
        docName,
        nodeId,
        settled,
        10_000,
        `node ${nodeId} idle (register-failure fail-closed)`,
      );
      expect(data["taskCounts"]).toMatchObject({ running: 0, failed: 1 });
      expect(data["content"]).not.toBe(url);

      // No studio_assets row links to this task (nothing was ever registered).
      const rows = await db
        .select()
        .from(schema.studioAssets)
        .where(eq(schema.studioAssets.generationTaskId, taskId));
      expect(rows.length).toBe(0);
    } finally {
      // Restore even on failure — later tests in this file share the fixture.
      await db
        .update(schema.projects)
        .set({ deletedAt: null })
        .where(eq(schema.projects.id, FIXTURE_PROJECT_ID));
    }
  });

  it("Test 8 (asset #A round-3): a local-handler output that is already OUR OWN URL is not re-hosted by Case 2", async () => {
    const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);
    const nodeId = crypto.randomUUID();

    // Local handlers return the URL of a registered upload; its ledger row
    // supplies the canonical identity when the task accepts the stored output.
    const core = await vi.importActual<typeof coreModule>("@breatic/core");
    const adapter = await core.getStorageAdapter();
    const fileUrl = adapter.publicUrl("cut-1.mp4");
    keyToUrl.set("cut-1.mp4", fileUrl);
    await assetService.register({
      ownerStudioId: FIXTURE_STUDIO_ID,
      actingUserId: FIXTURE_USER_ID,
      contentHash: crypto.createHash("sha256").update("registered-cut-1").digest("hex"),
      storageKey: "cut-1.mp4",
      fileUrl,
      sizeBytes: 12345,
      mimeType: "video/mp4",
      kind: "video",
      source: "upload",
    });
    const taskId = await runGeneration({
      nodeId,
      url: fileUrl,
    });

    await waitForCondition(
      async () => (await taskService.getByIdInternal(taskId))?.status === "completed",
      30_000,
      `task ${taskId} (own-url output) completed without re-host`,
    );
    const data = await waitForNodeData(
      hocuspocus,
      docName,
      nodeId,
      settled,
      10_000,
      `node ${nodeId} idle (own-url output)`,
    );
    expect(data["content"]).toBe(fileUrl);
  });
});

describe("transcription results and usage cross the real settlement and collaboration paths", () => {
  const MODEL = "google/gemini-3.8-flash";
  const TEXTS = [
    { name: "spoken words", text: "  Um, send the final draft.\nYes, today.  " },
    { name: "no-speech sentinel", text: "  NO_SPEECH\n" },
    { name: "no-speech explanation", text: "There is no audible speech in this recording." },
    { name: "incorrect model output", text: "A purple satellite ordered seventeen umbrellas." },
    { name: "empty answer", text: "" },
  ];

  beforeAll(async () => {
    initCore({
      ...process.env,
      PAYMENT_ENABLED: "true",
      CREDIT_MULTIPLIER: "1",
    });
    const granted = await serviceDb.transaction((tx) => creditLotService.grantTrialCredits({
      userId: FIXTURE_USER_ID,
      studioId: FIXTURE_STUDIO_ID,
      credits: 1000,
    }, tx));
    expect(granted).toMatchObject({
      userId: FIXTURE_USER_ID,
      designatedStudioId: FIXTURE_STUDIO_ID,
    });
    expect(Number(granted!.remainingCredits)).toBe(1000);
  });

  afterAll(() => {
    initCore(process.env);
  });

  /**
   * Wait for the queue's execution to end before reading its committed rows.
   * @param job - The queued execution, including a duplicate delivery.
   * @throws {Error} When the worker does not finish within the test budget.
   */
  async function waitForExecution(job: Job<TaskJobData>): Promise<void> {
    await waitForCondition(async () => {
      const state = await job.getState();
      return state === "completed" || state === "failed";
    }, 30_000, `transcription execution ${job.id} finished`);
    expect(await job.getState()).toBe("completed");
  }

  describe.each(["audio", "video"] as const)("%s transcription", (medium) => {
    describe.each([
      { costUsd: 0, credits: 0 },
      { costUsd: 0.0123, credits: 1.23 },
    ])("a provider cost of $costUsd USD", ({ costUsd, credits }) => {
      it.each(TEXTS)("writes $name verbatim and settles one charge across redelivery", async ({ text }) => {
        readingCtrl.text = text;
        readingCtrl.costUsd = costUsd;
        readingCtrl.requests = [];
        const balanceBefore = Number(await creditLotService.getSpendableCredits(FIXTURE_STUDIO_ID));
        const nodeId = crypto.randomUUID();
        const docName = canvasSpaceDocName(FIXTURE_PROJECT_ID, FIXTURE_SPACE_ID);
        await seedNode(hocuspocus, docName, nodeId, {
          name: "TRANSCRIBE-Recording",
          content: "Prior draft",
          attachments: [],
        }, "text");
        const params = {
          reading: "transcribe",
          keep_fillers: true,
          source_type: medium,
          source_url: `https://assets.test.invalid/${medium}/recording.${medium === "video" ? "mp4" : "m4a"}`,
          source_mime_type: medium === "video" ? "video/mp4" : "audio/mp4",
        };
        const [task] = await db.insert(schema.tasks).values({
          userId: FIXTURE_USER_ID,
          projectId: FIXTURE_PROJECT_ID,
          spaceId: FIXTURE_SPACE_ID,
          taskType: "understand",
          source: "understand",
          mode: "append",
          model: MODEL,
          params,
        }).returning();
        const taskId = task!.id;
        const jobData: TaskJobData = {
          taskId,
          taskType: "understand",
          userId: FIXTURE_USER_ID,
          projectId: FIXTURE_PROJECT_ID,
          spaceId: FIXTURE_SPACE_ID,
          source: "understand",
          mode: "append",
          model: MODEL,
          targetNodeIds: [nodeId],
          params,
        };
        await holdRowedRun({
          taskId,
          projectId: FIXTURE_PROJECT_ID,
          userId: FIXTURE_USER_ID,
          credits: async () => 2,
          create: async () => undefined,
        });
        const admitted = await startRowedRun({
          taskId,
          projectId: FIXTURE_PROJECT_ID,
          spaceId: FIXTURE_SPACE_ID,
          nodeIds: [nodeId],
          userId: FIXTURE_USER_ID,
          action: "transcribe",
          label: MODEL,
          enqueue: async () => tasksQueue.add("run-task", jobData, { attempts: 1 }),
          logTag: "transcribe_integration",
        });
        expect(admitted).toBe("pending");
        const queued = await taskService.getByIdInternal(taskId);
        const job = await tasksQueue.getJob(queued!.arqJobId!);
        expect(job?.data).toEqual(jobData);
        await waitForExecution(job!);

        const completed = await taskService.getByIdInternal(taskId);
        expect(completed).toMatchObject({
          status: "completed",
          creditsUsed: credits,
          billedCredits: credits,
          result: { outputs: [{ content: text }], finish_reason: "stop" },
        });
        expect(completed?.billedAt).toBeInstanceOf(Date);
        const node = await waitForNodeData(hocuspocus, docName, nodeId,
          (data) => settled(data) && data["bodyText"] === text,
          10_000, `transcription ${taskId} content and counts reached Yjs`);
        expect(node["bodyText"]).toBe(text);
        expect(node["taskCounts"]).toEqual({ running: 0, waiting: 0, done: 1, failed: 0, expired: 0 });
        expect(readingCtrl.requests).toHaveLength(1);
        expect(readingCtrl.requests[0]).toMatchObject({
          model: MODEL,
          items: [{ url: params.source_url, ledgerType: params.source_mime_type }],
        });

        const historyBefore = await db.select().from(schema.nodeHistory)
          .where(eq(schema.nodeHistory.taskId, taskId));
        expect(historyBefore).toHaveLength(1);
        expect(historyBefore[0]).toMatchObject({
          nodeId,
          content: text,
          status: "success",
          metadata: { model: MODEL, credits, params },
        });
        const nodeTasksBefore = await db.select().from(schema.nodeTasks)
          .where(eq(schema.nodeTasks.taskId, taskId));
        expect(nodeTasksBefore).toHaveLength(1);
        expect(nodeTasksBefore[0]).toMatchObject({
          nodeId,
          action: "transcribe",
          label: MODEL,
          status: "done",
          nodeHistoryId: historyBefore[0]!.id,
          errorMessage: null,
        });
        const usageBefore = await db.select().from(schema.agentUsageRecords)
          .where(eq(schema.agentUsageRecords.operationKey, `task:${taskId}`));
        expect(usageBefore).toHaveLength(1);
        expect(usageBefore[0]).toMatchObject({ feature: "canvas_transcribe", model: MODEL, provider: "openrouter" });
        expect(Number(usageBefore[0]!.costUsd)).toBe(costUsd);
        expect(Number(usageBefore[0]!.credits)).toBe(credits);
        const ledgerBefore = await db.select().from(schema.creditLedger)
          .where(eq(schema.creditLedger.referenceId, taskId));
        expect(ledgerBefore).toHaveLength(credits === 0 ? 0 : 1);
        if (credits > 0) {
          expect(ledgerBefore[0]).toMatchObject({ entryType: "spend", studioId: FIXTURE_STUDIO_ID });
          expect(Number(ledgerBefore[0]!.amount)).toBe(-credits);
        }
        expect(Number(await creditLotService.getSpendableCredits(FIXTURE_STUDIO_ID))).toBeCloseTo(balanceBefore - credits, 6);
        const hold = await db.select().from(schema.creditHolds)
          .where(eq(schema.creditHolds.referenceId, taskId));
        expect(hold).toHaveLength(1);
        expect(hold[0]!.status).toBe("released");

        const duplicate = await tasksQueue.add("run-task", jobData, { attempts: 1 });
        await waitForExecution(duplicate);
        expect(readingCtrl.requests).toHaveLength(1);
        expect(await db.select().from(schema.creditLedger)
          .where(eq(schema.creditLedger.referenceId, taskId))).toEqual(ledgerBefore);
        expect(await db.select().from(schema.agentUsageRecords)
          .where(eq(schema.agentUsageRecords.operationKey, `task:${taskId}`))).toEqual(usageBefore);
        expect(await db.select().from(schema.nodeHistory)
          .where(eq(schema.nodeHistory.taskId, taskId))).toEqual(historyBefore);
        expect(await db.select().from(schema.nodeTasks)
          .where(eq(schema.nodeTasks.taskId, taskId))).toEqual(nodeTasksBefore);
        expect(Number(await creditLotService.getSpendableCredits(FIXTURE_STUDIO_ID))).toBeCloseTo(balanceBefore - credits, 6);
        expect((await taskService.getByIdInternal(taskId))?.billedAt).toEqual(completed!.billedAt);
        expect((await readNodeData(hocuspocus, docName, nodeId))?.["bodyText"]).toBe(text);
      });
    });
  });
});
