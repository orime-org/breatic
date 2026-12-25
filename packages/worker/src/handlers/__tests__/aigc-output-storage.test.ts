// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model run's outputs after the vendor answered done (inner#2072).
 *
 * The run itself stays in the worker: `runModelTask` is the boundary here and answers what provider would. Once it
 * answers done, the dispatcher opens one upload grant per output the task writes and holds them with the answer
 * (`result.pendingRun`, inner#2287), hands a link output to an ft_ instance and inline bytes to the ingest upload and an
 * up_ instance, both naming this job as their waiter, then turns the handover into the vendor-returned fact
 * (`result.runDone` and `result.outputGrants`), records the provider result, clears the send mark and sleeps until its
 * final check. The pull loop registers each instance's message and promotes the job; a pickup that finds every grant
 * registered bills from the fact and delivers; a voided grant fails the task with no charge; an unregistered link
 * grant gets its ft_ instance created again under the same key; inline bytes whose up_ never got created are lost
 * with the process, so the grant is voided. Whatever wakes the task, and however often, it is charged once.
 *
 * Everything around the dispatcher is a stateful double rather than a script: one task row, the upload grants, the
 * ledger, and the ingest Worker answered over `fetch` (as `url-ingest-worker.integration.test.ts` doubles it). The
 * task row's double merges any write that carries `runDone`, `outputGrants` or `pendingRun` into `result`, so these
 * cases pin the fields the design names, not the name of the repository function that writes them; the handover's
 * conditional writes keep their real guard (the row must still hold the handover the pickup names). The real domain code, the real
 * shared ingest client and the real pull-loop router run on top of the doubles.
 */

import { encodeTaskFailure } from "@breatic/shared";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import fc from "fast-check";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";

const { NOW, DEADLINE, LEAD, POLL, BASE, SECRET, OURS, VENDOR_URL, RESERVED } = vi.hoisted(() => ({
  NOW: 1_700_000_000_000,
  DEADLINE: 1_700_000_000_000 + 7_200_000,
  LEAD: 60_000,
  POLL: 3_000,
  BASE: "https://ingest.test",
  SECRET: "test-ingest-secret",
  /** Where an object of ours is read; `keyFromUrl` answers a key only under it. */
  OURS: "https://cdn.ours.test/",
  VENDOR_URL: "https://vendor.example/tmp/out.png",
  /** Fields of a module double that are handed out as is, never as a generic writer. */
  RESERVED: (prop: string | symbol): boolean => typeof prop !== "string" || prop === "then" || prop.startsWith("__"),
}));

const h = vi.hoisted(() => {
  type Row = Record<string, unknown> & { result: Record<string, unknown> | null };
  type Grant = Record<string, unknown> & { storageKey: string; consumedAt: Date | null; voidedAt: Date | null; assetId: string | null };
  type Asset = Record<string, unknown> & { id: string; storageKey: string; fileUrl: string };
  const world = {
    row: {} as Row,
    grants: new Map<string, Grant>(),
    assets: new Map<string, Asset>(),
    /** Every write and every call worth ordering, in the order it happened. */
    log: [] as string[],
    grantSeq: 0,
    assetSeq: 0,
    /** Charge requests the completion recorded, and which of them were settled. */
    requests: [] as { id: string; amount: number; settled: boolean }[],
    /** When set, a write of `pendingRun` throws, as a lost database connection would (inner#2287). */
    failPendingRunWrite: false,
  };
  /** Merge what a write names into the row's result. */
  const mergeResult = (name: string, args: unknown[]): void => {
    for (const arg of args) {
      if (typeof arg !== "object" || arg === null || Array.isArray(arg)) continue;
      const fields = arg as Record<string, unknown>;
      const named = Object.keys(fields).filter((k) => k === "runDone" || k === "outputGrants" || k === "pendingRun");
      if (named.length > 0) {
        if (world.failPendingRunWrite && named.includes("pendingRun")) throw new Error("connection terminated while writing pendingRun");
        world.row.result = { ...(world.row.result ?? {}), ...Object.fromEntries(named.map((k) => [k, fields[k]])) };
        for (const k of named) world.log.push(`write:${k}`);
        return;
      }
    }
    // A writer named after the one field it takes, handed the value itself.
    const lower = name.toLowerCase();
    const value = args[1];
    if (value === undefined) return;
    if (lower.includes("rundone")) {
      world.row.result = { ...(world.row.result ?? {}), runDone: value };
      world.log.push("write:runDone");
    } else if (lower.includes("outputgrants") || lower.includes("grants")) {
      world.row.result = { ...(world.row.result ?? {}), outputGrants: value };
      world.log.push("write:outputGrants");
    }
  };
  /** A snapshot of the row as the database would hand it back. */
  const snapshot = (): Row => structuredClone(world.row);
  return {
    world,
    mergeResult,
    snapshot,
    runModelTask: vi.fn(),
    moveToDelayed: vi.fn(async () => undefined),
    promote: vi.fn(async () => undefined),
    issueUploadGrant: vi.fn(),
    settleTaskForNode: vi.fn(async () => undefined),
    recordGenerationSuccess: vi.fn(async () => ({ id: "history-1" })),
    upsertGenerationSucceeded: vi.fn(async () => ({ id: "activity-1" })),
    extendHold: vi.fn(async () => undefined),
    recordModelCall: vi.fn(),
    createUsageRecorder: vi.fn(),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), fatal: vi.fn(), trace: vi.fn() },
  };
});

vi.mock("@worker/handlers/model-task.js", () => ({ runModelTask: h.runModelTask, abandonedCosts: async () => ({ held: [], unanswered: false }) }));
vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: async () => DEADLINE }));
vi.mock("@worker/services/project-media.service.js", () => ({
  resolveRegisteredProjectMedia: async (_projectId: string, url: string) => {
    const asset = [...h.world.assets.values()].find((a) => a.fileUrl === url);
    if (asset === undefined) throw new Error(`no registered asset at ${url}`);
    return { assetId: asset.id, fileUrl: asset.fileUrl, kind: asset.kind, coverUrl: null, width: null, height: null, durationSeconds: null, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes };
  },
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const real = await importOriginal<typeof coreModule>();
  return {
    ...real,
    env: { INGEST_BASE_URL: BASE, INGEST_SHARED_SECRET: SECRET, CREDIT_MULTIPLIER: 1, ENV: "test" },
    logger: h.logger,
    runWithConsent: (_consent: unknown, fn: () => unknown) => fn(),
    reportCollaboratorFirstAction: vi.fn(async () => undefined),
    serverAnalyticsWanted: () => false,
    trackServerEvent: vi.fn(),
    claimFirstMilestone: vi.fn(async () => false),
    projectsRepo: { ...real.projectsRepo, findOwnerStudioId: vi.fn(async () => "studio-1") },
    getStreamRedis: () => ({}),
    getWorkerConfig: () => ({
      poll_interval: POLL,
      lock_duration_ms: 30_000,
      completion_retention_ms: 86_400_000,
      completion_pull: { wait_ms: 20_000, batch_size: 10, visibility_timeout_ms: 60_000, wake_retry_delay_ms: 1_000, error_backoff_ms: 5_000 },
    }),
    getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, final_check_lead_ms: LEAD, cost_wait_delay_ms: 1_000, cost_wait_attempts: 3 }),
    getStorageConfig: () => ({
      upload: { max_upload_bytes: 2_147_483_648, upload_idle_timeout_seconds: 60 },
      ingest: { ticket_expires_seconds: 3_600, part_size_bytes: 8_388_608, upright_jpeg_quality: 90 },
    }),
    getStorageAdapter: async () => ({
      keyFromUrl: (url: string) => (url.startsWith(OURS) ? url.slice(OURS.length) : null),
      publicUrl: (key: string) => `${OURS}${key}`,
    }),
    getUnderstandConfig: () => ({}),
    getAgentConfig: () => ({}),
    projectActivitiesRepo: { upsertGenerationSucceeded: h.upsertGenerationSucceeded, insertGenerationFailedIfAbsent: vi.fn(async () => null) },
    publishActivityNew: vi.fn(async () => undefined),
    announceSpaceTasksVersion: vi.fn(async () => undefined),
    publishSpaceTasksChanged: vi.fn(async () => undefined),
  };
});

// The task row: its known writes keep their real guards; any other write is the result's jsonb merge (inner#2072).
vi.mock("@domain/task/task.service.js", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const row = (): Record<string, unknown> & { result: Record<string, unknown> | null } => h.world.row;
  const known: Record<string, (...args: never[]) => Promise<unknown>> = {
    getByIdInternal: async () => h.snapshot(),
    markRunning: async () => row().startedAt,
    recordProviderResult: async (_id: string, url: string) => {
      h.world.log.push("recordProviderResult");
      row().providerResultUrl = url;
    },
    markFailed: async (_id: string, error: string, options: { settles?: boolean } = {}) => {
      if (row().billedAt !== null) return false;
      h.world.log.push("markFailed");
      Object.assign(row(), { status: "failed", errorMessage: error });
      if (options.settles === true) row().result = { ...(row().result ?? {}), settledAt: new Date(NOW).toISOString() };
      return true;
    },
    markCompletedAndBill: async (_id: string, result: Record<string, unknown>, credits: number, durationMs: number, charge: { amount: number } | null) => {
      if (row().billedAt !== null) return false;
      h.world.log.push("markCompletedAndBill");
      Object.assign(row(), { status: "completed", result, billedAt: new Date(NOW), billedCredits: credits, durationMs });
      if (charge !== null && charge.amount > 0) h.world.requests.push({ id: `req-${h.world.requests.length + 1}`, amount: charge.amount, settled: false });
      return true;
    },
    markCompleted: async (_id: string, result: Record<string, unknown>, durationMs: number) => {
      if (row().billedAt !== null || row().result?.costWait !== undefined) return false;
      h.world.log.push("markCompleted");
      Object.assign(row(), { status: "completed", result, durationMs });
      return true;
    },
  };
  return new Proxy({ ...real, ...known }, {
    get(target, prop, receiver) {
      if (!RESERVED(prop) && !(prop in known)) return async (...args: unknown[]) => (h.mergeResult(prop as string, args), true);
      return Reflect.get(target, prop, receiver);
    },
    has: (target, prop) => !RESERVED(prop) || prop in target,
  });
});
vi.mock("@domain/task/task.repo.js", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const { isDeepStrictEqual } = await import("node:util");
  const row = (): Record<string, unknown> & { result: Record<string, unknown> | null } => h.world.row;
  /** Whether the row holds exactly this handover, compared as the jsonb it is stored as. */
  const holds = (pendingRun: Record<string, unknown>): boolean =>
    row().result?.pendingRun !== undefined && isDeepStrictEqual(JSON.parse(JSON.stringify(row().result!.pendingRun)), JSON.parse(JSON.stringify(pendingRun)));
  const known: Record<string, (...args: never[]) => Promise<unknown>> = {
    getTaskById: async () => h.snapshot(),
    getProviderTicket: async () => ({ ticket: null, sendingAt: null }),
    holdsPendingRun: async (_id: string, pendingRun: Record<string, unknown>) => holds(pendingRun),
    promotePendingRun: async (_id: string, pendingRun: Record<string, unknown>) => {
      if (!holds(pendingRun)) return false;
      const { pendingRun: held, ...rest } = row().result!;
      const { runDone, outputGrants } = held as { runDone: unknown; outputGrants: unknown };
      row().result = { ...rest, runDone, outputGrants };
      h.world.log.push("write:runDone");
      return true;
    },
    dropPendingRun: async (_id: string, pendingRun: Record<string, unknown>, countSyncResend: boolean) => {
      if (!holds(pendingRun)) return false;
      const { pendingRun: _held, ...rest } = row().result!;
      const resends = typeof rest.syncResends === "number" ? rest.syncResends : 0;
      row().result = { ...rest, ...(countSyncResend && { syncResends: resends + 1 }) };
      h.world.log.push("drop:pendingRun");
      return true;
    },
    clearSending: async () => void h.world.log.push("clearSending"),
    markSending: async () => void h.world.log.push("markSending"),
    recordAttemptError: async (_id: string, error: string) => (row().errorMessage = error, true),
    markCompleted: async (_id: string, result: Record<string, unknown>, durationMs: number) => {
      if (row().billedAt !== null || row().result?.costWait !== undefined) return false;
      h.world.log.push("markCompleted");
      Object.assign(row(), { status: "completed", result, durationMs });
      return true;
    },
    updateCostWait: async (_id: string, result: Record<string, unknown>) => {
      if (row().billedAt !== null || row().result?.costWait === undefined) return false;
      row().result = result;
      return true;
    },
  };
  return new Proxy({ ...real, ...known }, {
    get(target, prop, receiver) {
      if (!RESERVED(prop) && !(prop in known)) return async (...args: unknown[]) => (h.mergeResult(prop as string, args), true);
      return Reflect.get(target, prop, receiver);
    },
    has: (target, prop) => !RESERVED(prop) || prop in target,
  });
});

// The upload grants (inner#2072).
vi.mock("@domain/asset/upload-grant.service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  issueUploadGrant: h.issueUploadGrant,
}));
vi.mock("@domain/asset/upload-grant.repo.js", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const find = async (key: string): Promise<unknown> => {
    const grant = h.world.grants.get(key);
    return grant === undefined ? null : structuredClone(grant);
  };
  return {
    ...real,
    findGrantByKey: find,
    lockGrantByKey: find,
    voidGrant: async (key: string, reason: string) => {
      const grant = h.world.grants.get(key);
      if (grant === undefined || grant.consumedAt !== null || grant.voidedAt !== null) return false;
      Object.assign(grant, { voidedAt: new Date(NOW), failureReason: reason });
      return true;
    },
  };
});

/** What the ledger answers for a key it registered. */
function registeredOutcome(status: "registered" | "already_registered", asset: Record<string, unknown>): Record<string, unknown> {
  return {
    status,
    assetId: asset.id,
    fileUrl: asset.fileUrl,
    kind: asset.kind,
    coverUrl: null,
    ownRow: true,
    width: asset.width ?? null,
    height: asset.height ?? null,
    durationSeconds: null,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
  };
}

// The ledger: registering consumes the grant and files the asset; an abort voids a grant nothing registered.
vi.mock("@domain/asset/ingest-report.service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyIngestReport: async (report: Record<string, unknown> & { storageKey: string; outcome: string }) => {
    const grant = h.world.grants.get(report.storageKey);
    if (grant === undefined) return { status: "voided" };
    if (grant.consumedAt !== null) return registeredOutcome("already_registered", h.world.assets.get(grant.assetId!)!);
    if (report.outcome === "aborted" || grant.voidedAt !== null) {
      grant.voidedAt ??= new Date(NOW);
      grant.failureReason ??= report.reason;
      h.world.log.push(`void:${report.storageKey}`);
      return { status: "voided" };
    }
    const contentType = String(report.contentType);
    const asset = {
      id: `asset-${++h.world.assetSeq}`,
      studioId: "studio-1",
      storageKey: report.storageKey,
      fileUrl: `${OURS}${report.storageKey}`,
      kind: contentType.split("/")[0] === "model" ? "file" : contentType.split("/")[0],
      mimeType: contentType,
      sizeBytes: report.sizeBytes,
      width: report.width ?? null,
      height: report.height ?? null,
      durationSeconds: null,
      contentHash: report.sha256,
      coverAssetId: null,
      source: "ai",
      generationTaskId: grant.generationTaskId,
      createdAt: new Date(NOW),
      deletedAt: null,
    };
    h.world.assets.set(asset.id, asset);
    Object.assign(grant, { consumedAt: new Date(NOW), assetId: asset.id });
    h.world.log.push(`register:${report.storageKey}`);
    return registeredOutcome("registered", asset);
  },
}));

// Any read of the asset table finds the ledger's row by id, key or url.
vi.mock("@domain/asset/asset.repo.js", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const match = (value: unknown): unknown => [...h.world.assets.values()].find((a) => value === a.id || value === a.storageKey || value === a.fileUrl);
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (RESERVED(prop) || typeof Reflect.get(target, prop, receiver) !== "function") return Reflect.get(target, prop, receiver);
      return async (...args: unknown[]) => {
        for (const arg of args) {
          if (Array.isArray(arg)) return arg.map(match).filter((a) => a !== undefined);
          const found = match(arg);
          if (found !== undefined) return structuredClone(found);
        }
        return null;
      };
    },
  });
});

vi.mock("@breatic/domain", async (importOriginal) => {
  const real = await importOriginal<typeof domainModule>();
  return {
    ...real,
    // No model here calls another on its own picture (inner#1696).
    provider: () => ({ followedRun: () => undefined }),
    creditLotService: {
      ...real.creditLotService,
      pendingChargeRequestId: async () => h.world.requests.find((r) => !r.settled)?.id ?? null,
      settleCharge: async (id: string) => {
        const request = h.world.requests.find((r) => r.id === id)!;
        const billed = !request.settled;
        request.settled = true;
        h.world.log.push(`settleCharge:${id}`);
        return { billed, charged: String(request.amount), shortfall: "0.000000", studioId: "studio-1", lotIds: [] };
      },
    },
    creditHoldService: { ...real.creditHoldService, releaseHold: vi.fn(async () => undefined), extendHold: h.extendHold },
    nodeHistoryService: {
      ...real.nodeHistoryService,
      recordGenerationSuccess: h.recordGenerationSuccess,
      recordGenerationFailure: vi.fn(async () => undefined),
      updateGenerationCredits: vi.fn(async () => undefined),
    },
    settleTaskForNode: h.settleTaskForNode,
    materialFacts: async () => new Map(),
    upstreamStepRepo: { ...real.upstreamStepRepo, failOpenSteps: vi.fn(async () => undefined) },
    assetService: { ...real.assetService, resolveOwnerStudioId: vi.fn(async () => "studio-1") },
    createUsageRecorder: h.createUsageRecorder,
    keysById: async (id: string | null) => (id === null ? null : { keys: { owner: "account", keyOf: () => "acct-key" } }),
    keyOwnerOf: async (id: string | null) => (id === null ? undefined : "payer-account"),
    // A dollar is a credit here.
    creditsForUsd: (usd: number) => usd,
    // No model declares an output type, so each output keeps its task type's.
    modelCatalog: { ...real.modelCatalog, getModelCatalog: () => ({ image: [], video: [], audio: [], tts: [], three_d: [] }) },
  };
});

import { DelayedError, type Job } from "bullmq";
import { verifyUploadTicket, workflowInstanceId, type UploadTicketPayload } from "@breatic/shared";

import { runTask, type RunDone } from "@worker/handlers/dispatch.js";
import { settleHandoverOutputs, type OutputGrant } from "@worker/handlers/aigc/store-outputs.js";
import { runProviderSync, type ProviderSyncDeps } from "@worker/handlers/provider-sync.js";
import type { ProviderSyncJobData } from "@worker/handlers/provider-sync-wait.js";
import type { MediaAnswer, MediaTicket } from "@breatic/provider/media";
import { routeCompletion } from "@worker/completions/route-completion.js";

/** One request the ingest double received. */
interface Asked {
  method: string;
  path: string;
  body: Record<string, unknown>;
  ticket: UploadTicketPayload | null;
  bytes: number;
}

/** How the ingest double answers each route. */
const ingest = {
  asked: [] as Asked[],
  /** The instances created, by storage key: which kind, and the waiter it names. */
  created: new Map<string, { prefix: "ft" | "up"; waiter: unknown; contentType: string | undefined }>(),
  /** The open uploads, by id. */
  uploads: new Map<string, { storageKey: string; contentType: string }>(),
  ft: "ok" as "ok" | "unavailable",
  open: "ok" as "ok" | "hang",
  parts: "ok" as "ok" | "unavailable",
  /** What the status route answers for an instance that was created; a complete one answers its message. */
  status: "running" as "running" | "errored" | "complete",
};

/**
 * Read a ticket the way the Worker does.
 * @param token - The ticket header.
 * @returns Its payload, or null.
 */
async function readTicket(token: string | null): Promise<UploadTicketPayload | null> {
  if (token === null) return null;
  const read = await verifyUploadTicket(token, SECRET, NOW);
  return read.ok ? read.payload : null;
}

/**
 * The ingest Worker, answered over `fetch`.
 * @param input - The request url.
 * @param init - Its method, headers and body.
 * @returns The Worker's answer.
 */
async function ingestDouble(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input));
  const method = init.method ?? "GET";
  const headers = new Headers(init.headers);
  const ticket = await readTicket(headers.get("x-upload-ticket"));
  const raw = init.body;
  const bytes = raw instanceof Blob ? raw.size : raw instanceof Uint8Array ? raw.byteLength : typeof raw === "string" ? raw.length : 0;
  const body = typeof raw === "string" && raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
  ingest.asked.push({ method, path: url.pathname, body, ticket, bytes });
  const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const unavailable = (): Response => new Response("unavailable", { status: 503, headers: { "retry-after": "0" } });

  if (method === "POST" && url.pathname === "/workflows/ft") {
    if (ingest.ft === "unavailable") return unavailable();
    if (ticket === null) return new Response("bad ticket", { status: 401 });
    ingest.created.set(ticket.storageKey, { prefix: "ft", waiter: body.waiter, contentType: ticket.contentType });
    h.world.log.push("create:ft");
    return json({});
  }
  if (method === "POST" && url.pathname === "/uploads") {
    if (ingest.open === "hang") return new Promise<Response>(() => undefined);
    if (ticket === null) return new Response("bad ticket", { status: 401 });
    const uploadId = `upl-${ingest.uploads.size + 1}`;
    ingest.uploads.set(uploadId, { storageKey: ticket.storageKey, contentType: ticket.contentType });
    return json({ uploadId, token: "tok-1" });
  }
  const part = /^\/uploads\/([^/]+)\/parts\/(\d+)$/.exec(url.pathname);
  if (method === "PUT" && part !== null) {
    if (ingest.parts === "unavailable") return unavailable();
    const n = Number(part[2]);
    return json({ partNumber: n, etag: `etag-${n}`, token: `tok-${n + 1}` });
  }
  const complete = /^\/uploads\/([^/]+)\/complete$/.exec(url.pathname);
  if (method === "POST" && complete !== null) {
    const upload = ingest.uploads.get(complete[1]!);
    if (upload === undefined) return new Response("no upload", { status: 409 });
    ingest.created.set(upload.storageKey, { prefix: "up", waiter: body.waiter, contentType: upload.contentType });
    h.world.log.push("create:up");
    return json({}, 202);
  }
  const instance = /^\/workflows\/((?:ft|up)_[0-9a-f]+)$/.exec(url.pathname);
  if (method === "GET" && instance !== null) {
    for (const [key, made] of ingest.created) {
      if ((await workflowInstanceId(made.prefix, key)) !== instance[1]) continue;
      return json({ status: ingest.status, ...(ingest.status === "complete" && { output: await messageOf(key) }) });
    }
    return new Response("not found", { status: 404 });
  }
  return new Response(`no route ${method} ${url.pathname}`, { status: 404 });
}

/**
 * A `tasks` job as the queue hands it over.
 * @param data - What differs from a canvas image generation.
 * @param attemptsMade - Attempts already spent.
 * @returns The job.
 */
function jobOf(data: Record<string, unknown> = {}, attemptsMade = 0): Job {
  return {
    id: "job-1",
    attemptsMade,
    stalledCounter: 0,
    opts: { attempts: 3 },
    moveToDelayed: h.moveToDelayed,
    updateData: vi.fn(async () => undefined),
    extendLock: async () => 1,
    data: {
      taskId: "task-1",
      taskType: "image",
      userId: "user-1",
      projectId: "proj-1",
      spaceId: "space-1",
      params: { prompt: "a cat" },
      model: "nano-banana-2",
      targetNodeIds: ["node-1"],
      mode: "append",
      ...data,
    },
  } as unknown as Job;
}

/** How one pickup ended: back to sleep until a moment, or returned. */
type Pickup = { slept: number } | { returned: Record<string, unknown> };

/**
 * Run one pickup the way BullMQ does.
 * @param job - The job.
 * @returns How it ended.
 */
async function pickup(job: Job = jobOf()): Promise<Pickup> {
  h.moveToDelayed.mockClear();
  try {
    return { returned: await runTask(job, "lock") };
  } catch (err) {
    if (!(err instanceof DelayedError)) throw err;
    return { slept: (h.moveToDelayed.mock.calls.at(-1) as unknown[] | undefined)?.[0] as number };
  }
}

/**
 * The message an output's instance writes.
 * @param storageKey - The grant the instance stored into.
 * @param outcome - Stored, or refused with a reason.
 * @returns The message.
 */
async function messageOf(storageKey: string, outcome: "done" | "refused" = "done"): Promise<Record<string, unknown>> {
  const made = ingest.created.get(storageKey);
  if (made === undefined) throw new Error(`no instance was created for ${storageKey}`);
  return {
    kind: made.prefix === "ft" ? "fetch_finished" : "upload_finished",
    objectId: storageKey,
    source: await workflowInstanceId(made.prefix, storageKey),
    ...(made.waiter !== undefined && { waiter: made.waiter }),
    ...(outcome === "done"
      ? {
          status: "done",
          report: { storageKey, sha256: "a".repeat(64), sizeBytes: 2_048, contentType: made.contentType ?? "image/png", width: 64, height: 64 },
        }
      : { status: "refused", reason: "unsupported_type" }),
  };
}

/**
 * Route the message an output's instance writes, as the pull loop does.
 * @param storageKey - The grant the instance stored into.
 * @param outcome - Stored, or refused with a reason.
 * @returns The router's decision.
 */
async function messageFor(storageKey: string, outcome: "done" | "refused" = "done"): Promise<unknown> {
  const message = await messageOf(storageKey, outcome);
  return routeCompletion(message, { getJob: async () => ({ getState: async () => "delayed", promote: h.promote }), enqueueSettlement: vi.fn() });
}

/** The keys of the grants opened so far, in the order they were opened. */
const grantKeys = (): string[] => [...h.world.grants.keys()];

/** What the vendor answers by default: one link, a known cost, served by the reseller. */
const DONE = {
  outputs: [{ kind: "url", url: VENDOR_URL }],
  costs: [{ state: "known", usd: 2, source: "billing" }],
  servedBy: "reseller",
  passedOverCosts: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  h.world.row = {
    id: "task-1",
    status: "running",
    startedAt: new Date(NOW - 1_000),
    createdAt: new Date(NOW - 2_000),
    billedAt: null,
    billedCredits: null,
    providerResultUrl: null,
    providerTaskId: null,
    keyId: null,
    llmKeyId: null,
    errorMessage: null,
    durationMs: null,
    result: null,
  };
  h.world.grants.clear();
  h.world.assets.clear();
  h.world.log.length = 0;
  h.world.grantSeq = 0;
  h.world.assetSeq = 0;
  h.world.requests.length = 0;
  h.world.failPendingRunWrite = false;
  ingest.asked.length = 0;
  ingest.created.clear();
  ingest.uploads.clear();
  ingest.ft = "ok";
  ingest.open = "ok";
  ingest.parts = "ok";
  ingest.status = "running";
  vi.stubGlobal("fetch", vi.fn(ingestDouble));
  h.runModelTask.mockResolvedValue(DONE);
  h.issueUploadGrant.mockImplementation(async (params: { taskType: string; ext: string; expiresAt: Date; declaredSize: number; context: Record<string, unknown> }) => {
    h.world.log.push("issueUploadGrant");
    const key = `${params.taskType}/2026-11-26/${++h.world.grantSeq}_out${params.ext}`;
    h.world.grants.set(key, {
      id: `grant-${h.world.grantSeq}`,
      storageKey: key,
      studioId: "studio-1",
      projectId: "proj-1",
      userId: "user-1",
      declaredSize: params.declaredSize,
      expiresAt: params.expiresAt,
      assetSource: params.context.assetSource ?? null,
      generationTaskId: params.context.generationTaskId ?? null,
      consumedAt: null,
      voidedAt: null,
      assetId: null,
      landing: null,
    });
    return { key, studioId: "studio-1" };
  });
  h.createUsageRecorder.mockImplementation((options: Record<string, unknown>) => ({
    operation: { operationKey: options.operationKey, feature: options.feature, actorUserId: options.actorUserId, projectId: options.projectId },
    recordServiceCall: vi.fn(),
    recordModelCall: h.recordModelCall,
    recordLookedUpCall: vi.fn(),
    awaitingLookup: () => [],
    settle: async () => 0,
    settleForCharge: async () => ({ credits: 0, writeFailures: [] }),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("after the vendor answered done", () => {
  it("holds the answer with its grants, creates the instance, then writes the vendor-returned fact before recording the provider result and clearing the send mark", async () => {
    h.world.row.keyId = "55555555-5555-4555-8555-555555555555";
    h.runModelTask.mockResolvedValue({
      ...DONE,
      costs: [{ state: "known", usd: 2, source: "billing", payer: "account" }, { state: "pending", lookup: { upstream: "reseller", predictionId: "p-77" } }],
      passedOverCosts: [{ state: "known", usd: 0.25, source: "billing" }],
      notice: "rig_failed",
    });

    await pickup();

    const runDone = h.world.row.result?.runDone as Record<string, unknown> | undefined;
    expect(runDone).toBeDefined();
    expect(runDone).toMatchObject({ servedBy: "reseller", notice: "rig_failed", model: "nano-banana-2" });
    const written = JSON.stringify(runDone);
    // The costs, the cost given up, the lookup still pending, the account's key row and each output's link.
    expect(written).toContain("p-77");
    expect(written).toContain("0.25");
    expect(written).toContain("55555555-5555-4555-8555-555555555555");
    expect(written).toContain(VENDOR_URL);
    expect(h.world.row.result).not.toHaveProperty("pendingRun");
    // inner#2287: grants opened → answer held as pendingRun → instance created → vendor-returned fact → provider result
    // recorded → send mark cleared.
    const log = h.world.log;
    const order = ["issueUploadGrant", "write:pendingRun", "create:ft", "write:runDone", "recordProviderResult", "clearSending"].map((entry) => log.indexOf(entry));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("keeps only a marker for an output answered as inline bytes in the fact, never the bytes", async () => {
    const bytes = new TextEncoder().encode("INLINE-PIXELS-0123456789");
    h.runModelTask.mockResolvedValue({ ...DONE, outputs: [{ kind: "bytes", bytes, contentType: "image/png" }], servedBy: "wavespeed" });

    await pickup();

    const runDone = h.world.row.result?.runDone;
    expect(runDone).toBeDefined();
    const written = JSON.stringify(runDone);
    expect(written).not.toContain("INLINE-PIXELS");
    expect(written).not.toContain("Buffer");
    expect(written).not.toContain(String(bytes[0]) + "," + String(bytes[1]));
  });

  // Already so today (dispatch.ts output-count check): kept to pin that the check comes before the fact and the grants.
  it("fails a model mini-tool whose outputs do not match its nodes as no_result, before any fact or grant and with no charge", async () => {
    const result = await pickup(jobOf({ source: "mini_tool", toolId: "image.remove-bg", model: undefined, targetNodeIds: ["node-1", "node-2"] }));

    expect(result).toEqual({ returned: { failed: true, reason: "output_count_mismatch" } });
    expect(h.world.row.errorMessage).toBe("no_result");
    expect(h.world.row.result?.runDone).toBeUndefined();
    expect(h.issueUploadGrant).not.toHaveBeenCalled();
    expect(h.world.log).not.toContain("markCompletedAndBill");
  });
});

describe("a separation whose results are matched by track (inner#2082)", () => {
  const NODES = ["node-1", "node-2", "node-3"];
  const stems = { source: "mini_tool", toolId: "audio.separate", model: undefined, taskType: "audio", params: { audio: "https://cdn/in.mp3", split: "stems" }, targetNodeIds: NODES };

  it("writes the tracks it answered and names the node whose track never came, without failing the run", async () => {
    h.runModelTask.mockResolvedValue({ ...DONE, outputs: [{ kind: "url", url: "https://vendor.example/s.mp3", label: "speaker" }, { kind: "url", url: "https://vendor.example/m.mp3", label: "bgm" }] });

    const result = await pickup(jobOf(stems));

    expect(result).not.toEqual({ returned: { failed: true, reason: "output_count_mismatch" } });
    expect(h.world.row.result?.runDone).toMatchObject({ missing: [{ index: 1, reason: encodeTaskFailure("track_missing", { track: "sfx" }) }] });
    expect(h.issueUploadGrant).toHaveBeenCalledTimes(2);
  });

  it("fails the whole run with no charge when none of the tracks came", async () => {
    h.runModelTask.mockResolvedValue({ ...DONE, outputs: [{ kind: "url", url: "https://vendor.example/v.mp3", label: "vocals" }] });

    const result = await pickup(jobOf(stems));

    expect(result).toEqual({ returned: { failed: true, reason: "output_count_mismatch" } });
    expect(h.world.log).not.toContain("markCompletedAndBill");
  });
});

describe("a mini-tool whose one node takes every result (inner#2467)", () => {
  const layers = { source: "mini_tool", toolId: "image.layers", model: undefined, params: { image: "https://cdn/in.png", max_images: 17 } };
  const answer = (count: number): Record<string, unknown> => ({ ...DONE, outputs: Array.from({ length: count }, (_, n) => ({ kind: "url", url: `https://vendor.example/tmp/layer-${n}.png` })) });
  /** What the last settle handed the node. */
  const settled = (): Record<string, unknown> => (h.settleTaskForNode.mock.calls.at(-1) as unknown as [unknown, unknown, Record<string, unknown>])[2];

  /** Run the task until every output is registered, then the pickup that completes it. */
  async function runThrough(): Promise<void> {
    await pickup(jobOf(layers));
    for (const key of grantKeys()) await messageFor(key);
    await pickup(jobOf(layers));
  }

  it("stores each picture, puts them all on the one node, and charges once", async () => {
    h.runModelTask.mockResolvedValue(answer(5));

    await runThrough();

    expect(h.issueUploadGrant).toHaveBeenCalledTimes(5);
    const urls = grantKeys().map((key) => `${OURS}${key}`);
    expect(settled()).toMatchObject({ outcome: "done", nodeId: "node-1", result: { content: urls[0] } });
    expect((settled().results as { status: string; result: { content: string } }[]).map((cell) => cell.result.content)).toEqual(urls);
    expect(h.recordGenerationSuccess).toHaveBeenCalledTimes(1);
    expect(h.world.requests).toEqual([{ id: "req-1", amount: 2, settled: true }]);
  });

  it("delivers the same set again when the billed run is delivered again", async () => {
    h.runModelTask.mockResolvedValue(answer(5));
    await runThrough();
    const [first, row] = [structuredClone(settled()), structuredClone(h.recordGenerationSuccess.mock.calls[0])];
    h.settleTaskForNode.mockClear();
    h.recordGenerationSuccess.mockClear();

    await pickup(jobOf(layers, 1));

    expect(settled()).toEqual(first);
    expect(h.recordGenerationSuccess.mock.calls).toEqual([row]);
    expect(h.runModelTask).toHaveBeenCalledOnce();
    expect(h.world.requests).toHaveLength(1);
  });

  it("gives a run that answered one picture that picture alone, with no set", async () => {
    h.runModelTask.mockResolvedValue(answer(1));

    await runThrough();

    expect(settled()).toMatchObject({ outcome: "done", result: { content: `${OURS}${grantKeys()[0]}` } });
    expect(settled()).not.toHaveProperty("results");
  });

  it("fails a run that answered no picture, with no charge", async () => {
    h.runModelTask.mockResolvedValue(answer(0));

    const result = await pickup(jobOf(layers));

    expect(result).toEqual({ returned: { failed: true, reason: "output_count_mismatch" } });
    expect(h.world.row.errorMessage).toBe("no_result");
    expect(h.world.log).not.toContain("markCompletedAndBill");
  });

  it("whatever number of pictures comes back, keeps them all and one history row carrying the whole charge", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 40 }), async (count) => {
        h.world.row = { ...h.world.row, status: "running", billedAt: null, billedCredits: null, providerResultUrl: null, errorMessage: null, result: null };
        h.world.grants.clear();
        h.world.assets.clear();
        h.world.requests.length = 0;
        ingest.created.clear();
        h.recordGenerationSuccess.mockClear();
        h.runModelTask.mockResolvedValue(answer(count));

        await runThrough();

        expect(settled().results).toHaveLength(count);
        expect(h.recordGenerationSuccess).toHaveBeenCalledTimes(1);
        const [written] = h.recordGenerationSuccess.mock.calls[0] as unknown as [{ metadata: { credits: number } }];
        expect(written.metadata.credits).toBe(h.world.row.billedCredits);
        expect(h.world.requests.map((request) => request.amount)).toEqual([h.world.row.billedCredits]);
      }),
      { numRuns: 20 },
    );
  });
});

describe("opening the output grants", () => {
  it("opens one grant per output the task writes, lasting until the task's deadline, and records them in order", async () => {
    // A canvas generation writes one output; whatever else the vendor answered is not stored.
    h.runModelTask.mockResolvedValue({ ...DONE, outputs: [{ kind: "url", url: VENDOR_URL }, { kind: "url", url: "https://vendor.example/tmp/extra.png" }] });

    await pickup();

    expect(h.issueUploadGrant).toHaveBeenCalledOnce();
    expect(h.issueUploadGrant).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "proj-1",
      actingUserId: "user-1",
      taskType: "image",
      ext: ".png",
      expiresAt: new Date(DEADLINE),
      context: { assetSource: "ai", generationTaskId: "task-1", derived: true },
    }));
    const outputGrants = h.world.row.result?.outputGrants as unknown[] | undefined;
    expect(outputGrants).toHaveLength(1);
    expect(JSON.stringify(outputGrants![0])).toContain(grantKeys()[0]);
    expect(ingest.asked.filter((a) => a.path === "/workflows/ft").map((a) => a.body.url)).toEqual([VENDOR_URL]);
  });

  it("settles a grant that cannot be opened as a Stage 2 failure before the answer is held, with no charge and no rethrow", async () => {
    h.issueUploadGrant.mockRejectedValue(new Error("grant insert failed"));

    const result = await pickup();

    expect("returned" in result && result.returned).toMatchObject({ failed: true });
    // inner#2287: grants are opened before the answer is held, so nothing of it was written; the settled failure is
    // what keeps a redelivery from asking the vendor again.
    expect(h.world.row.result).not.toHaveProperty("pendingRun");
    expect(h.world.row.result).not.toHaveProperty("runDone");
    expect(h.world.row.status).toBe("failed");
    expect(typeof h.world.row.result?.settledAt).toBe("string");
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(h.runModelTask).toHaveBeenCalledOnce();
    expect(ingest.asked).toEqual([]);
  });
});

describe("handing each output to storage", () => {
  it.each([
    ["image", "nano-banana-2", "image/png"],
    ["video", "kling-test", "video/mp4"],
    ["three_d", "hunyuan-3d-test", "model/gltf-binary"],
  ])("creates an ft_ instance for the link output of a %s task on %s that wakes this job, its ticket declaring %s", async (taskType, model, contentType) => {
    const result = await pickup(jobOf({ taskType, model }));

    const [key] = grantKeys();
    const created = ingest.asked.filter((a) => a.method === "POST" && a.path === "/workflows/ft");
    expect(created).toHaveLength(1);
    expect(created[0]!.body).toMatchObject({ url: VENDOR_URL, waiter: { queue: "tasks", jobId: "job-1" }, deadlineAt: DEADLINE });
    expect(created[0]!.ticket).toMatchObject({ storageKey: key, contentType });
    expect(created[0]!.ticket!.typeFromSource).toBeUndefined();
    // Asleep until its final check, holding no slot.
    expect(result).toEqual({ slept: DEADLINE - LEAD });
    expect(h.world.log).not.toContain("markCompletedAndBill");
  });

  it("writes inline bytes into the grant through the ingest upload and finishes them in an up_ instance that wakes this job", async () => {
    const bytes = new TextEncoder().encode("inline-png-bytes");
    h.runModelTask.mockResolvedValue({ ...DONE, outputs: [{ kind: "bytes", bytes, contentType: "image/png" }], servedBy: "wavespeed" });

    const result = await pickup();

    const [key] = grantKeys();
    const opened = ingest.asked.filter((a) => a.method === "POST" && a.path === "/uploads");
    expect(opened).toHaveLength(1);
    expect(opened[0]!.ticket).toMatchObject({ storageKey: key, contentType: "image/png" });
    const sent = ingest.asked.filter((a) => a.method === "PUT" && /\/parts\//.test(a.path)).reduce((sum, a) => sum + a.bytes, 0);
    expect(sent).toBe(bytes.byteLength);
    const completed = ingest.asked.filter((a) => a.method === "POST" && /\/complete$/.test(a.path));
    expect(completed).toHaveLength(1);
    expect(completed[0]!.body).toMatchObject({ waiter: { queue: "tasks", jobId: "job-1" } });
    expect(ingest.created.get(key!)?.prefix).toBe("up");
    expect(result).toEqual({ slept: DEADLINE - LEAD });
  });

  it("counts an output already in our storage as registered and bills it in the same pickup, after writing the fact", async () => {
    const own = `${OURS}image/2026-11-26/own.png`;
    h.world.assets.set("asset-own", { id: "asset-own", storageKey: "image/2026-11-26/own.png", fileUrl: own, kind: "image", mimeType: "image/png", sizeBytes: 10 });
    h.runModelTask.mockResolvedValue({ ...DONE, outputs: [{ kind: "url", url: own }] });

    const result = await pickup();

    expect("returned" in result).toBe(true);
    expect(h.world.row.result?.runDone ?? h.world.log.includes("write:runDone")).toBeTruthy();
    expect(ingest.asked).toEqual([]);
    expect(h.world.log.filter((entry) => entry === "markCompletedAndBill")).toHaveLength(1);
    expect(h.settleTaskForNode).toHaveBeenCalled();
  });

  it("voids the grant and fails the task with no charge when the ft_ instance cannot be created after the transport's three sends", async () => {
    ingest.ft = "unavailable";

    const result = await pickup();

    expect("returned" in result && result.returned).toMatchObject({ failed: true });
    expect(ingest.asked.filter((a) => a.path === "/workflows/ft")).toHaveLength(3);
    const [key] = grantKeys();
    expect(key).toBeDefined();
    expect(h.world.grants.get(key!)!.voidedAt).not.toBeNull();
    expect(h.world.row.status).toBe("failed");
    expect(h.world.log).not.toContain("markCompletedAndBill");
  });

  it("voids the grant and fails the task with no charge when the inline bytes cannot be handed over", async () => {
    ingest.parts = "unavailable";
    h.runModelTask.mockResolvedValue({ ...DONE, outputs: [{ kind: "bytes", bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" }], servedBy: "wavespeed" });

    const result = await pickup();

    expect("returned" in result && result.returned).toMatchObject({ failed: true });
    const [key] = grantKeys();
    expect(key).toBeDefined();
    expect(h.world.grants.get(key!)!.voidedAt).not.toBeNull();
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(ingest.created.size).toBe(0);
  });
});

describe("each pickup after the outputs were handed over", () => {
  it("bills from the recorded fact and delivers once the pull loop registered every output, never asking the vendor again", async () => {
    await pickup();
    const [key] = grantKeys();

    await messageFor(key!);
    expect(h.promote).toHaveBeenCalledOnce();
    const result = await pickup();

    expect("returned" in result).toBe(true);
    expect(h.runModelTask).toHaveBeenCalledOnce();
    expect(h.world.row.billedCredits).toBe(2);
    expect(h.world.requests).toEqual([{ id: "req-1", amount: 2, settled: true }]);
    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ outcome: "done", result: expect.objectContaining({ content: `${OURS}${key}` }) }),
    );
  });

  it("records what the account's own key paid as usage at 0 credits from the fact, and charges nothing", async () => {
    h.world.row.keyId = "55555555-5555-4555-8555-555555555555";
    h.runModelTask.mockResolvedValue({ ...DONE, costs: [{ state: "known", usd: 3, source: "billing", payer: "account" }] });
    await pickup();
    await messageFor(grantKeys()[0]!);

    await pickup();

    expect(h.world.row.billedCredits).toBe(0);
    expect(h.world.requests).toEqual([]);
    expect(h.createUsageRecorder).toHaveBeenCalledWith(expect.objectContaining({ operationKey: "task:task-1", feature: "canvas_generation", keyId: "55555555-5555-4555-8555-555555555555" }));
    expect(h.recordModelCall).toHaveBeenCalledWith(expect.objectContaining({ upstream: "reseller" }));
  });

  it("waits on a cost the vendor has not billed yet once every output is registered, instead of billing", async () => {
    h.runModelTask.mockResolvedValue({ ...DONE, costs: [{ state: "known", usd: 0.5, source: "reported" }, { state: "pending", lookup: { upstream: "reseller", predictionId: "p-1" } }] });
    await pickup();
    await messageFor(grantKeys()[0]!);

    const result = await pickup();

    expect(h.world.log).toContain("markCompleted");
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(h.world.row.result?.costWait).toBeDefined();
    expect(result).toEqual({ slept: NOW + 1_000 });
  });

  it("fails the task with no charge when an output was refused", async () => {
    await pickup();
    await messageFor(grantKeys()[0]!, "refused");

    const result = await pickup();

    expect("returned" in result && result.returned).toMatchObject({ failed: true });
    expect(h.world.row.status).toBe("failed");
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(h.runModelTask).toHaveBeenCalledOnce();
  });

  // A later pickup reads the instance first; one the Worker no longer holds is created again.
  it("creates the ft_ instance again under the same key on a pickup whose read finds none, and sleeps again", async () => {
    await pickup();
    const [key] = grantKeys();
    ingest.created.clear();

    const result = await pickup();

    const created = ingest.asked.filter((a) => a.method === "POST" && a.path === "/workflows/ft");
    expect(created.map((a) => a.ticket?.storageKey)).toEqual([key, key]);
    expect(created[1]!.body).toMatchObject({ url: VENDOR_URL, waiter: { queue: "tasks", jobId: "job-1" } });
    expect(grantKeys()).toEqual([key]);
    expect(result).toEqual({ slept: DEADLINE - LEAD });
    expect(h.runModelTask).toHaveBeenCalledOnce();
    expect(h.world.log).not.toContain("markCompletedAndBill");
  });

  // A running instance is the output on its way; creating it again could only fail, and a failure after
  // the transport's three sends would void a healthy output.
  it("reads a running ft_ instance on a later pickup and keeps waiting, creating nothing however the create would answer", async () => {
    await pickup();
    const [key] = grantKeys();
    ingest.ft = "unavailable";

    const result = await pickup();

    expect(ingest.asked.filter((a) => a.method === "POST" && a.path === "/workflows/ft")).toHaveLength(1);
    expect(h.world.grants.get(key!)!.voidedAt).toBeNull();
    expect(h.world.row.status).toBe("running");
    expect(result).toEqual({ slept: DEADLINE - LEAD });
  });

  it("voids the grant when the ft_ instance the read found missing cannot be created again", async () => {
    await pickup();
    const [key] = grantKeys();
    ingest.created.clear();
    ingest.ft = "unavailable";

    const result = await pickup();

    expect("returned" in result && result.returned).toMatchObject({ failed: true });
    expect(h.world.grants.get(key!)!.voidedAt).not.toBeNull();
    expect(h.world.log).not.toContain("markCompletedAndBill");
  });

  // The instance finished but its message was not registered yet; reading it at the deadline registers it.
  it("registers an output whose instance completed when read at the deadline, then bills and delivers", async () => {
    await pickup();
    const [key] = grantKeys();
    ingest.status = "complete";
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE);

    const result = await pickup();

    expect("returned" in result && result.returned).not.toMatchObject({ failed: true });
    expect(h.world.grants.get(key!)!.consumedAt).not.toBeNull();
    expect(h.world.log.filter((entry) => entry === "markCompletedAndBill")).toHaveLength(1);
    expect(h.world.requests).toEqual([{ id: "req-1", amount: 2, settled: true }]);
    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ outcome: "done", result: expect.objectContaining({ content: `${OURS}${key}` }) }),
    );
    expect(ingest.asked.filter((a) => a.method === "POST" && a.path === "/workflows/ft")).toHaveLength(1);
  });

  it("voids an output whose instance still runs at the deadline, failing the task with no charge", async () => {
    await pickup();
    const [key] = grantKeys();
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE);

    const result = await pickup();

    expect("returned" in result && result.returned).toMatchObject({ failed: true });
    expect(h.world.grants.get(key!)!.voidedAt).not.toBeNull();
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(ingest.asked.filter((a) => a.method === "POST" && a.path === "/workflows/ft")).toHaveLength(1);
  });

  // At the final check an unregistered grant's instance is read, and one that errored is never
  // restarted.
  it("voids an unregistered grant whose instance reads errored at the final check, failing the task in Stage 2 with no charge", async () => {
    await pickup();
    const [key] = grantKeys();
    ingest.status = "errored";
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE - LEAD);

    const result = await pickup();

    expect("returned" in result && result.returned).toMatchObject({ failed: true, reason: "persist_failed" });
    expect(h.world.grants.get(key!)!.voidedAt).not.toBeNull();
    expect(h.world.row.status).toBe("failed");
    expect(typeof h.world.row.result?.settledAt).toBe("string");
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(h.world.requests).toEqual([]);
    expect(h.runModelTask).toHaveBeenCalledOnce();
  });

  it("voids an inline output's grant and fails the task when its up_ was never created, the bytes having been lost with the process", async () => {
    ingest.open = "hang";
    h.runModelTask.mockResolvedValue({ ...DONE, outputs: [{ kind: "bytes", bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" }], servedBy: "wavespeed" });
    // The first pickup's process stops while it opens the upload: it never comes back.
    void pickup();
    await vi.waitFor(() => expect(ingest.asked.some((a) => a.path === "/uploads")).toBe(true));
    ingest.open = "ok";
    // A row the previous release wrote: the vendor-returned fact and its grants, with no handover (inner#2287 keeps
    // this path for rows written before it).
    const { pendingRun, ...rest } = h.world.row.result!;
    h.world.row.result = { ...rest, ...(pendingRun as Record<string, unknown>) };

    const result = await pickup(jobOf({}, 0));

    expect("returned" in result && result.returned).toMatchObject({ failed: true });
    expect(h.world.grants.get(grantKeys()[0]!)!.voidedAt).not.toBeNull();
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(h.runModelTask).toHaveBeenCalledOnce();
  });

  it("opens the grants a crash left unopened after the fact was written, then hands the output to storage", async () => {
    // A row the previous release wrote: it wrote the vendor-returned fact first, and its process stopped before it
    // opened the grants (inner#2287 keeps this path for rows written before it).
    const runDone: RunDone = { outputs: [{ url: VENDOR_URL }], model: "nano-banana-2", servedBy: "reseller", credits: 2, pending: [], passedOverCosts: [] };
    h.world.row.result = { runDone };

    const result = await pickup();

    expect(h.runModelTask).not.toHaveBeenCalled();
    expect(h.world.row.result?.outputGrants).toHaveLength(1);
    expect(ingest.asked.filter((a) => a.path === "/workflows/ft")).toHaveLength(1);
    expect(result).toEqual({ slept: DEADLINE - LEAD });
  });
});

describe("re-entry order", () => {
  it("goes on to storage for a task holding the fact even when a provider result is recorded on its row", async () => {
    await pickup();
    h.world.row.providerResultUrl ??= VENDOR_URL;
    await messageFor(grantKeys()[0]!);

    const result = await pickup(jobOf({}, 1));

    expect(result).not.toEqual({ returned: { failed: true, reason: "no_retry_after_provider" } });
    expect(h.world.log.filter((entry) => entry === "markCompletedAndBill")).toHaveLength(1);
    expect(h.runModelTask).toHaveBeenCalledOnce();
  });

  /** One thing that reaches the task after the vendor answered. */
  type Event = "timer" | "redelivery" | "message" | "duplicate";

  // Redeliveries, duplicate messages and messages arriving before or after any pickup never charge twice.
  it("charges once and asks the vendor once, whatever wakes the task, in whatever order and however often", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom<Event>("timer", "redelivery", "message", "duplicate"), { maxLength: 8 }), async (events) => {
        h.world.row = { ...h.world.row, status: "running", billedAt: null, billedCredits: null, providerResultUrl: null, errorMessage: null, result: null };
        h.world.grants.clear();
        h.world.assets.clear();
        h.world.requests.length = 0;
        h.world.log.length = 0;
        ingest.created.clear();
        h.runModelTask.mockClear();

        await pickup();
        let sent = false;
        for (const event of events) {
          const key = grantKeys()[0];
          if (event === "timer") await pickup();
          if (event === "redelivery") await pickup(jobOf({}, 1));
          if ((event === "message" || (event === "duplicate" && sent)) && key !== undefined && ingest.created.has(key)) {
            await messageFor(key);
            sent = true;
          }
        }
        // The message every run ends with, and the pickup it wakes.
        await messageFor(grantKeys()[0]!);
        await pickup();
        await pickup(jobOf({}, 1));

        expect(h.runModelTask).toHaveBeenCalledOnce();
        expect(h.world.log.filter((entry) => entry === "markCompletedAndBill")).toHaveLength(1);
        expect(h.world.requests).toHaveLength(1);
        expect(h.world.log.filter((entry) => entry.startsWith("settleCharge:"))).toHaveLength(1);
      }),
      { numRuns: 25 },
    );
  });
});

/** The ft_ creates the ingest double received. */
const ftCreates = (): Asked[] => ingest.asked.filter((a) => a.method === "POST" && a.path === "/workflows/ft");

// inner#2287: settling a handover only reads where each output stands; it never creates an instance. A link output's
// missing instance is created by the store that follows, a missing inline output's bytes are gone.
describe("settling a handover a pickup left", () => {
  it("keeps a link output whose instance is missing without creating it", async () => {
    await pickup();
    const grants = h.world.row.result?.outputGrants as OutputGrant[];
    const [key] = grantKeys();
    ingest.created.clear();

    const reach = await settleHandoverOutputs({
      taskId: "task-1",
      projectId: "proj-1",
      userId: "user-1",
      deadlineAt: DEADLINE,
      waiter: { queue: "tasks", jobId: "job-1" },
      outputs: [{ url: VENDOR_URL }],
      kinds: [],
      grants,
      recordGrants: async () => undefined,
    });

    expect(reach).toBe("kept");
    expect(ftCreates().map((a) => a.ticket?.storageKey)).toEqual([key]);
    expect(ingest.created.size).toBe(0);
    expect(h.world.grants.get(key!)!.voidedAt).toBeNull();
  });

  it("answers bytesLost for an inline output whose instance is missing, creating nothing", async () => {
    h.runModelTask.mockResolvedValue({ ...DONE, outputs: [{ kind: "bytes", bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" }], servedBy: "wavespeed" });
    await pickup();
    const grants = h.world.row.result?.outputGrants as OutputGrant[];
    ingest.created.clear();
    const asked = ingest.asked.length;

    const reach = await settleHandoverOutputs({
      taskId: "task-1",
      projectId: "proj-1",
      userId: "user-1",
      deadlineAt: DEADLINE,
      waiter: { queue: "tasks", jobId: "job-1" },
      outputs: [{ inline: true, contentType: "image/png" }],
      kinds: [],
      grants,
      recordGrants: async () => undefined,
    });

    expect(reach).toBe("bytesLost");
    expect(ingest.asked.slice(asked).filter((a) => a.method !== "GET")).toEqual([]);
    expect(ingest.created.size).toBe(0);
  });
});

// inner#2287: the handover exists only once pendingRun is written; a write that fails is storing that failed, settled
// as a Stage 2 failure with no charge, never a handover another pickup took over.
describe("a handover whose pendingRun cannot be written", () => {
  it("settles the task failed in Stage 2 with no charge on the tasks job, creating no instance", async () => {
    h.world.failPendingRunWrite = true;

    const result = await pickup();

    expect(result).not.toEqual({ returned: { superseded: true } });
    expect("returned" in result && result.returned).toMatchObject({ failed: true, reason: "persist_failed" });
    expect(h.world.row.status).toBe("failed");
    expect(typeof h.world.row.result?.settledAt).toBe("string");
    expect(h.world.row.result).not.toHaveProperty("pendingRun");
    expect(h.world.row.result).not.toHaveProperty("runDone");
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(h.world.requests).toEqual([]);
    expect(h.runModelTask).toHaveBeenCalledOnce();
    expect(h.issueUploadGrant).toHaveBeenCalledOnce();
    expect(ftCreates()).toEqual([]);
  });

  it("settles the task failed in Stage 2 with no charge on the provider-sync child, so its tasks job finds a settled failure", async () => {
    h.world.failPendingRunWrite = true;
    const ticket = { version: 1, model: "nano-banana-2", phase: "send", steps: [{ kind: "generate", status: "pending" }], syncSend: true } as unknown as MediaTicket;
    const answer = { state: "done", outputs: [{ kind: "url", url: VENDOR_URL }], costs: [{ state: "known", usd: 2, source: "billing" }], servedBy: "openrouter", passedOverCosts: [], clones: [], retiredClones: [], warnings: [] } as unknown as MediaAnswer;
    const send = vi.fn(async () => answer);
    const deps = {
      runner: { plan: vi.fn(), send, poll: vi.fn(), recover: vi.fn(), ticketFromLegacy: vi.fn(), abandon: vi.fn() },
      tickets: {
        getProviderTicket: async () => ({ ticket, sendingAt: null }),
        storeTicket: vi.fn(async () => true),
        markSending: vi.fn(async () => undefined),
        clearSending: vi.fn(async () => undefined),
      },
      clones: { liveClonesFor: vi.fn(), recordClone: vi.fn(async () => true), retireClone: vi.fn() },
      keysOf: vi.fn(async () => undefined),
    } as unknown as ProviderSyncDeps;
    const data: ProviderSyncJobData = {
      taskId: "task-1",
      parentJobId: "job-1",
      task: (jobOf().data as Record<string, unknown>),
      version: 1,
      model: "nano-banana-2",
      displayName: "Nano Banana 2",
      deadlineAt: DEADLINE,
      lastAttempt: false,
      outputCount: 1,
      feature: "canvas_generation",
      studioId: null,
      cloneOwner: null,
      keyId: null,
      llmKeyId: null,
    } as unknown as ProviderSyncJobData;

    await runProviderSync({ id: "provider-sync-task-1-1-0", data, attemptsMade: 0 } as unknown as Job<ProviderSyncJobData>, deps);

    expect(send).toHaveBeenCalledOnce();
    expect(h.issueUploadGrant).toHaveBeenCalledOnce();
    // Settled: the tasks job's re-entry replays the failure instead of finding a run with neither answer nor handover.
    expect(h.world.row.status).toBe("failed");
    expect(typeof h.world.row.result?.settledAt).toBe("string");
    expect(h.world.row.result).not.toHaveProperty("pendingRun");
    expect(h.world.row.result).not.toHaveProperty("runDone");
    expect(h.world.log).not.toContain("markCompletedAndBill");
    expect(h.world.requests).toEqual([]);
    expect(ftCreates()).toEqual([]);
  });
});
