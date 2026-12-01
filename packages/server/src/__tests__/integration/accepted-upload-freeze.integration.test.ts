// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import postgres from "postgres";
import type * as DomainModule from "@breatic/domain";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { closeAccountConsumers, createQueue, env, getRedis, initCore, loadLocales, requestAccountConsumerFreeze, revokeSession, sessionCookieName, setSession, startAccountConsumers } from "@breatic/core";
import { backendUploadService, UPLOAD_FINISH_QUEUE } from "@breatic/domain";
import { ackCompletionsAtIngest, pullCompletionsAtIngest, signSessionToken, verifyUploadTicket, workflowInstanceId, type LeasedCompletion, type SessionTokenPayload } from "@breatic/shared";
import type { Hono } from "hono";
import { createCompletionInbox, getCompletionInbox } from "@server/modules/completion-inbox/completion-inbox.js";
import { ACCOUNT_FROZEN_STOP } from "@server/agent/account-run-access.js";
import { saveToStorageFor } from "@server/agent/save-to-storage.js";
import { pendingAfterReply, settleAfterReply } from "@server/utils/after-reply.js";
import { openUpload } from "@server/modules/asset/upload-opening.js";
import { waitUntilBlockedOn } from "./lock-probe.js";
import { seedOwner, send } from "./chat-run-harness.js";

// Only the external model is scripted; SDK tools, grants, HTTP and finalizers are real.
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof DomainModule>();
  const { assemblyProvider, fakeProvider } = await import("../helpers/fake-provider.js");
  const { MockLanguageModelV4 } = await import("ai/test");
  const { FINISHED_ASKING_FOR_A_TOOL } = await import("../helpers/model-double.js");
  actual.initProvider(assemblyProvider());
  return { ...actual, provider: fakeProvider(() => new MockLanguageModelV4({ doStream: async () => ({
    stream: new ReadableStream({ start(controller) {
      controller.enqueue({ type: "tool-call", toolCallId: "accepted-original-sdk-tool", toolName: "save_image", input: '{"url":"https://images.example.test/sdk-original.png"}' });
      controller.enqueue(FINISHED_ASKING_FOR_A_TOOL); controller.close();
    } }),
  }) })) };
});

let sql: ReturnType<typeof postgres>;
let peer: Server;
let base: string;
const pendingStarts: Array<(upload: StartedUpload) => void> = [];
const starts: StartedUpload[] = [];
const messages: LeasedCompletion[] = [];
const acknowledged: string[] = [];
const terminated: string[] = [];
let holdCreate: Promise<void> | null = null;
let app: Hono;
let finishQueue: ReturnType<typeof createQueue>;

/** The exact original upload facts received by the loopback ingest peer. */
interface StartedUpload { storageKey: string; deadlineAt: number; waiter: { inbox: string; key: string } }

/** Receive one real HTTP JSON request body from our storage client. */
async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

/** Answer the existing signed create and completion-pull protocol over a real socket. */
async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.headers["x-ingest-secret"] !== env.INGEST_SHARED_SECRET) { res.writeHead(401).end(); return; }
  const path = req.url ?? "";
  if (path === "/workflows/ft") {
    const checked = await verifyUploadTicket(String(req.headers["x-upload-ticket"] ?? ""), env.INGEST_SHARED_SECRET, Date.now());
    if (!checked.ok) { res.writeHead(401).end(); return; }
    const body = await bodyOf(req);
    const upload = { storageKey: checked.payload.storageKey, deadlineAt: Number(body.deadlineAt), waiter: body.waiter as StartedUpload["waiter"] };
    const resolve = pendingStarts.shift(); if (resolve) resolve(upload); else starts.push(upload);
    if (holdCreate !== null) await holdCreate;
    res.writeHead(200, { "content-type": "application/json" }).end("{}"); return;
  }
  if (path === "/completions/pull") {
    const body = await bodyOf(req);
    const own = messages.filter((entry) => (entry.body as { waiter: { inbox: string } }).waiter.inbox === String(body.outbox).replace("completions:server:", ""));
    for (const entry of own) messages.splice(messages.indexOf(entry), 1);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ messages: own })); return;
  }
  if (path === "/completions/ack") {
    const body = await bodyOf(req); const acks = body.acks as Array<{ lease_id: string }>;
    acknowledged.push(...acks.map((entry) => entry.lease_id)); res.writeHead(200).end(); return;
  }
  if (path.endsWith("/terminate")) { terminated.push(path); res.writeHead(200).end(); return; }
  res.writeHead(404).end();
}

/** Wait for the real backend grant and ft_ creation request. */
function started(): Promise<StartedUpload> {
  const first = starts.shift();
  return first ? Promise.resolve(first) : new Promise((resolve) => pendingStarts.push(resolve));
}

/** Deliver the original completion through the existing real HTTP pull and acknowledge functions. */
async function complete(upload: StartedUpload, inbox: ReturnType<typeof createCompletionInbox>, hash: string): Promise<string> {
  const lease = randomUUID();
  messages.push({ lease_id: lease, id: randomUUID(), timestamp_ms: Date.now(), attempts: 1, body: {
    kind: "fetch_finished", waiter: upload.waiter, objectId: upload.storageKey, source: await workflowInstanceId("ft", upload.storageKey), status: "done",
    report: { storageKey: upload.storageKey, sha256: hash, sizeBytes: 128, contentType: "image/png", width: 40, height: 30, durationSeconds: null, cover: null, upright: null },
  } });
  await inbox.pullOnce(); return lease;
}

/** Create a real owner and Project for actual grant, quota, registry and storage accounting. */
async function owner(): Promise<{ userId: string; studioId: string; projectId: string }> {
  const userId = randomUUID(), studioId = randomUUID(), projectId = randomUUID();
  await sql`insert into users(id,email,email_verified) values(${userId},${`${userId}@example.test`},true)`;
  await sql`insert into studios(id,slug,name,type,created_by_user_id) values(${studioId},${studioId},'Accepted upload','personal',${userId})`;
  await sql`insert into studio_members(studio_id,user_id,role) values(${studioId},${userId},'admin')`;
  await sql`insert into projects(id,slug,name,studio_id,created_by_user_id) values(${projectId},${projectId},'Accepted upload',${studioId},${userId})`;
  await sql`insert into project_members(project_id,user_id,role) values(${projectId},${userId},'owner')`;
  return { userId, studioId, projectId };
}

/** Build the actual process inbox against the signed loopback peer. */
function inbox(): ReturnType<typeof createCompletionInbox> {
  return createCompletionInbox({ settings: { batch_size: 10, visibility_timeout_ms: 60000, wait_ms: 0, error_backoff_ms: 1000 }, client: {
    pull: (request, signal) => pullCompletionsAtIngest(base, env.INGEST_SHARED_SECRET, request, signal),
    ack: (request) => ackCompletionsAtIngest(base, env.INGEST_SHARED_SECRET, request),
  } });
}

/** Hold a precise asynchronous boundary until the case releases it. */
function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** The same fixed identity a real authenticated request passes to the upload opener. */
function publicUpload(who: { userId: string; projectId: string }, accessVersion = 0): ReturnType<typeof openUpload> {
  return openUpload({ projectId: who.projectId, actingUserId: who.userId, declaredSize: 128, taskType: "image", ext: ".png", expiresAt: new Date(Date.now() + 7_200_000), context: { nodeId: randomUUID(), spaceId: randomUUID() } },
    { budgetMs: 7_200_000, action: "upload", label: "Accepted upload" }, { userId: who.userId, accessVersion }, true);
}

/** Freeze under the same real actor lock as account management. */
async function freeze(who: { userId: string }): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${who.userId}`}))`;
    await tx`update users set frozen_at=now(),freeze_reason='Upload admission test',access_version=1 where id=${who.userId}`;
  });
}

beforeAll(async () => {
  peer = createServer((req, res) => { void answer(req, res).catch((error: unknown) => { res.writeHead(500).end(String(error)); }); });
  await new Promise<void>((resolve) => peer.listen(0, "127.0.0.1", resolve));
  const address = peer.address(); if (address === null || typeof address === "string") throw new Error("No loopback peer address");
  base = `http://127.0.0.1:${address.port}`;
  appendFileSync(join(tmpdir(), "backoffice189-upload-peer-resources.jsonl"), `${JSON.stringify({ event: "listen", pid: process.pid, base, at: new Date().toISOString() })}\n`);
  initCore({ ...process.env, INGEST_BASE_URL: base }); loadLocales(); sql = postgres(inject("DATABASE_URL"), { max: 4 });
  app = (await import("@server/app.js")).createApp();
  finishQueue = createQueue(UPLOAD_FINISH_QUEUE);
});
afterAll(async () => {
  await settleAfterReply(); await closeAccountConsumers(); await getCompletionInbox().stop(); await finishQueue?.close(); await sql?.end({ timeout: 1 });
  peer.closeAllConnections(); await new Promise<void>((resolve, reject) => peer.close((error) => error ? reject(error) : resolve()));
  appendFileSync(join(tmpdir(), "backoffice189-upload-peer-resources.jsonl"), `${JSON.stringify({ event: "closed", pid: process.pid, base, at: new Date().toISOString() })}\n`);
});

describe("actual MainAgent and its original accepted upload", () => {
  it("records the real SDK tool grant, acknowledges Agent freeze before upload completion, then registers only the original asset", async () => {
    await startAccountConsumers(() => {});
    const who = await seedOwner(sql, app); const release = gate(); holdCreate = release.promise;
    let upload: StartedUpload | undefined;
    try {
      await (await send(app, who)).text();
      upload = await started();
      await freeze(who);
      const control = { key: `bo-${randomUUID()}`, userId: who.userId, cutoffVersion: 1 };
      await expect.poll(async () => (await requestAccountConsumerFreeze(control)).status, { timeout: 10_000 }).toBe("completed");
      const [reply] = await sql<{ parts: Array<Record<string, unknown>> }[]>`SELECT parts FROM conversation_messages WHERE conversation_id=${who.conversationId} AND role='assistant' AND deleted_at IS NULL`;
      expect(reply!.parts.find((part) => part.toolCallId === "accepted-original-sdk-tool")).toMatchObject({
        type: "tool", toolName: "save_image", status: "error", acceptedUploads: [{ uploadId: upload.storageKey, deadlineAt: upload.deadlineAt }],
      });
      expect(reply!.parts).toContainEqual({ type: "interrupted", reason: "account_access" });
      expect(pendingAfterReply()).toContainEqual(expect.objectContaining({ task: "accepted_upload", uploadId: upload.storageKey }));
      const [grant] = await sql`SELECT consumed_at,voided_at FROM upload_grants WHERE storage_key=${upload.storageKey}`;
      expect(grant).toEqual({ consumed_at: null, voided_at: null });
    } finally {
      release.resolve(); holdCreate = null;
      if (upload) await complete(upload, getCompletionInbox(), "c".repeat(64));
      await settleAfterReply();
    }
    const [grant] = await sql`SELECT consumed_at IS NOT NULL AS consumed,voided_at FROM upload_grants WHERE storage_key=${upload.storageKey}`;
    expect(grant).toEqual({ consumed: true, voided_at: null });
    const [refs] = await sql`SELECT count(*)::int AS count FROM project_asset_refs WHERE project_id=${who.projectId} AND deleted_at IS NULL`;
    expect(refs).toEqual({ count: 1 });
  });
});

describe("an original multipart session finishes within its accepted grant", () => {
  const parts = [{ partNumber: 1, etag: "original-etag" }];

  /** Sign the original upload facts, as the ingest Worker does after a part. */
  async function token(storageKey: string, uploadId: string, over: Partial<SessionTokenPayload> = {}): Promise<string> {
    return signSessionToken({ storageKey, uploadId, contentType: "image/png", expiresAt: Date.now() + 7_200_000, partSize: 128, totalParts: 1, ...over }, env.INGEST_SHARED_SECRET);
  }

  /** Call only the original completion endpoint, without making a new ticket. */
  async function finish(uploadId: string, signed: string, cookie?: string, receipts = parts): Promise<Response> {
    return app.request(`/api/v1/assets/uploads/${uploadId}/complete`, { method: "POST", headers: { "Content-Type": "application/json", "x-upload-token": signed, ...(cookie === undefined ? {} : { cookie }) }, body: JSON.stringify({ parts: receipts }) });
  }

  it("queues the original completion after freeze and session revocation, charging its original owner", async () => {
    const who = await owner(); const other = await owner(); const grant = await publicUpload(who); const uploadId = randomUUID();
    const oldToken = randomUUID(); await setSession(getRedis(), oldToken, who.userId);
    const signed = await token(grant.key, uploadId);
    await freeze(who); await revokeSession(getRedis(), oldToken);
    const response = await finish(uploadId, signed, `${sessionCookieName()}=${oldToken}`);
    expect(response.status, await response.clone().text()).toBe(202);
    expect((await finish(uploadId, signed)).status).toBe(202);
    const otherToken = randomUUID(); await setSession(getRedis(), otherToken, other.userId);
    expect((await finish(uploadId, signed, `${sessionCookieName()}=${otherToken}`)).status).toBe(202);
    const job = await finishQueue.getJob(grant.key);
    expect(job?.data).toMatchObject({ storageKey: grant.key, uploadId, parts, token: signed });
    expect(await getRedis().zcard(`${env.ENV}:ratelimit:upload-complete-user:${who.userId}`)).toBe(3);
    expect(await getRedis().exists(`${env.ENV}:ratelimit:upload-complete-user:${other.userId}`)).toBe(0);
    expect((await finishQueue.getJobs(["waiting", "delayed", "active"])).filter((entry) => entry.id === grant.key)).toHaveLength(1);
    const competing = randomUUID(); expect((await finish(competing, await token(grant.key, competing))).status).toBe(409);
    await job?.remove();
    const newTicket = await app.request("/api/v1/assets/upload-ticket", { method: "POST", headers: { "Content-Type": "application/json", cookie: `${sessionCookieName()}=${oldToken}` }, body: JSON.stringify({ project_id: who.projectId, filename: "new.png", content_type: "image/png", size: 128, client_hash: "a".repeat(64) }) });
    expect(newTicket.status).toBe(401);
  });

  it("refuses forged, expired, foreign-path or wrong-layout sessions without enlarging a grant", async () => {
    const who = await owner(); const grant = await publicUpload(who); const uploadId = randomUUID();
    const signed = await token(grant.key, uploadId);
    expect((await finish(uploadId, "forged.token")).status).toBe(401);
    expect((await finish(uploadId, await token(grant.key, uploadId, { expiresAt: Date.now() - 1 }))).status).toBe(401);
    expect((await finish(randomUUID(), signed)).status).toBe(401);
    expect((await finish(uploadId, await token(grant.key, uploadId, { totalParts: 2 }))).status).toBe(400);
    expect((await finish(uploadId, await token(`image/unknown-${randomUUID()}.png`, uploadId))).status).toBe(404);
    const [row] = await sql`select finalizing_upload_id from upload_grants where storage_key=${grant.key}`;
    expect(row).toEqual({ finalizing_upload_id: null });
    expect(await finishQueue.getJob(grant.key)).toBeUndefined();
  });
});
beforeEach(() => { starts.length = 0; messages.length = 0; acknowledged.length = 0; terminated.length = 0; holdCreate = null; });

describe("accepted uploads preserve real grant and completion registration after freeze", () => {
  it("ends frozen Agent waiting while the accepted ft_ creation HTTP reply is still held", async () => {
    const who = await owner(); const waits = inbox(); const stop = new AbortController(); const release = gate(); const onAccepted = vi.fn();
    holdCreate = release.promise;
    let ended = false;
    const target = { ...who, waits, onAccepted, accountIdentity: { userId: who.userId, accessVersion: 0 } };
    const result = saveToStorageFor(target)("https://images.example.test/held.png", stop.signal, { toolCallId: "tool-original" }).then((value) => { ended = true; return value; }, (error: unknown) => { ended = true; return error; });
    const upload = await started(); await freeze(who); stop.abort(ACCOUNT_FROZEN_STOP);
    try {
      await vi.waitFor(() => expect(ended).toBe(true));
      expect(onAccepted).toHaveBeenCalledExactlyOnceWith({ uploadId: upload.storageKey, deadlineAt: upload.deadlineAt, toolCallId: "tool-original" });
      expect(pendingAfterReply()).toContainEqual(expect.objectContaining({ task: "accepted_upload", uploadId: upload.storageKey }));
    } finally { release.resolve(); holdCreate = null; await result; await complete(upload, waits, "c".repeat(64)); await settleAfterReply(); }
    expect(await result).toBe(ACCOUNT_FROZEN_STOP);
    const [row] = await sql`select count(*)::int as count from studio_assets where studio_id=${who.studioId} and deleted_at is null`;
    expect(row).toEqual({ count: 1 });
  });
  it("ends frozen Agent waiting before the original completion registers exactly one asset and Project reference", async () => {
    const who = await owner(); const waits = inbox(); const stop = new AbortController(); const hash = randomUUID().replaceAll("-", "").repeat(2);
    const result = saveToStorageFor({ ...who, waits, accountIdentity: { userId: who.userId, accessVersion: 0 } })("https://images.example.test/accepted.png", stop.signal).catch((error: unknown) => error);
    const upload = await started();
    await sql`update users set frozen_at=now(),freeze_reason='Accepted upload test',access_version=1 where id=${who.userId}`;
    stop.abort(ACCOUNT_FROZEN_STOP); expect(await result).toBe(ACCOUNT_FROZEN_STOP);
    try {
      const [grant] = await sql`select consumed_at,voided_at from upload_grants where storage_key=${upload.storageKey}`;
      expect(grant).toEqual({ consumed_at: null, voided_at: null });
      expect(pendingAfterReply()).toContainEqual(expect.objectContaining({ task: "accepted_upload", uploadId: upload.storageKey }));
      expect(terminated).not.toContain(`/workflows/${await workflowInstanceId("ft", upload.storageKey)}/terminate`);
    } finally { await complete(upload, waits, hash); await settleAfterReply(); }
    const [registered] = await sql`select count(*)::int as count, sum(size_bytes)::int as bytes from studio_assets where studio_id=${who.studioId} and deleted_at is null`;
    expect(registered).toEqual({ count: 1, bytes: 128 });
    const [reference] = await sql`select count(*)::int as count from project_asset_refs where project_id=${who.projectId} and deleted_at is null`;
    expect(reference).toEqual({ count: 1 });
    const [grant] = await sql`select consumed_at is not null as consumed,voided_at from upload_grants where storage_key=${upload.storageKey}`;
    expect(grant).toEqual({ consumed: true, voided_at: null });
    const duplicate = await complete(upload, waits, hash); expect(acknowledged).toContain(duplicate);
    const [after] = await sql`select count(*)::int as count from studio_assets where studio_id=${who.studioId} and deleted_at is null`;
    expect(after).toEqual({ count: 1 }); expect(pendingAfterReply()).toEqual([]);
  });

  it("keeps ordinary stop first voided and ignores an actual late completion", async () => {
    const who = await owner(); const waits = inbox(); const stop = new AbortController(); const reason = new DOMException("User stopped", "AbortError");
    const result = saveToStorageFor({ ...who, waits, accountIdentity: { userId: who.userId, accessVersion: 0 } })("https://images.example.test/stopped.png", stop.signal).catch((error: unknown) => error);
    const upload = await started(); stop.abort(reason); stop.abort(ACCOUNT_FROZEN_STOP); expect(await result).toBe(reason);
    await complete(upload, waits, "b".repeat(64)); await settleAfterReply();
    const [grant] = await sql`select consumed_at,voided_at is not null as voided from upload_grants where storage_key=${upload.storageKey}`;
    expect(grant).toEqual({ consumed_at: null, voided: true });
    const [assets] = await sql`select count(*)::int as count from studio_assets where studio_id=${who.studioId} and deleted_at is null`;
    expect(assets).toEqual({ count: 0 });
  });
});

describe("new upload grants use the fixed original account identity", () => {
  it("keeps real SQL admission visible to shutdown while an earlier actor decision is still held", async () => {
    const who = await owner(); const waits = inbox(); const stop = new AbortController(); const held = gate(); const release = gate();
    const freezing = sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${who.userId}`}))`; held.resolve(); await release.promise;
      await tx`update users set frozen_at=now(),freeze_reason='Pending upload admission',access_version=1 where id=${who.userId}`;
    });
    await held.promise;
    const saving = saveToStorageFor({ ...who, waits, accountIdentity: { userId: who.userId, accessVersion: 0 } })("https://images.example.test/pending.png", stop.signal).catch((error: unknown) => error);
    let drained = false; let drain: Promise<void> | undefined;
    try {
      await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]); stop.abort(ACCOUNT_FROZEN_STOP);
      drain = settleAfterReply().then(() => { drained = true; });
      expect(pendingAfterReply()).toContainEqual(expect.objectContaining({ task: "agent_upload_admission", userId: who.userId, projectId: who.projectId }));
      await Promise.resolve(); expect(drained).toBe(false);
    } finally { release.resolve(); await freezing; await saving; await drain; }
    expect(await saving).toMatchObject({ code: "account_frozen" }); expect(starts).toEqual([]); expect(pendingAfterReply()).toEqual([]);
    const [grant] = await sql`select count(*)::int as count from upload_grants where user_id=${who.userId}`;
    expect(grant).toEqual({ count: 0 });
  });

  it("does not open a public grant, node row or activity for an already frozen identity", async () => {
    const who = await owner(); await freeze(who);
    await expect(publicUpload(who)).rejects.toMatchObject({ code: "account_frozen" });
    const [grant] = await sql`select count(*)::int as count from upload_grants where user_id=${who.userId}`;
    const [task] = await sql`select count(*)::int as count from node_tasks where started_by_user_id=${who.userId}`;
    const [activity] = await sql`select count(*)::int as count from account_activity_events where user_id=${who.userId}`;
    expect([grant, task, activity]).toEqual([{ count: 0 }, { count: 0 }, { count: 0 }]);
  });

  it("does not open an Agent grant or contact ft_ for an already frozen identity", async () => {
    const who = await owner(); await freeze(who);
    const fixed = { projectId: who.projectId, actingUserId: who.userId, accountIdentity: { userId: who.userId, accessVersion: 0 } };
    await expect(backendUploadService.startUserLinkFetch("https://images.example.test/frozen.png", fixed, { inbox: randomUUID(), key: "original" })).rejects.toMatchObject({ code: "account_frozen" });
    const [grant] = await sql`select count(*)::int as count from upload_grants where user_id=${who.userId}`;
    expect(grant).toEqual({ count: 0 }); expect(starts).toEqual([]);
  });

  it("does not upgrade an old identity after account restoration", async () => {
    const who = await owner(); await freeze(who); await sql`update users set frozen_at=null,freeze_reason=null where id=${who.userId}`;
    await expect(publicUpload(who)).rejects.toMatchObject({ code: "session_ended" });
    const fixed = { projectId: who.projectId, actingUserId: who.userId, accountIdentity: { userId: who.userId, accessVersion: 0 } };
    await expect(backendUploadService.startUserLinkFetch("https://images.example.test/stale.png", fixed, { inbox: randomUUID(), key: "original" })).rejects.toMatchObject({ code: "session_ended" });
    const [grant] = await sql`select count(*)::int as count from upload_grants where user_id=${who.userId}`;
    expect(grant).toEqual({ count: 0 });
    const fresh = await publicUpload(who, 1); expect(fresh.taskId).toEqual(expect.any(String));
  });

  it("waits behind an earlier freeze and refuses without persisting a public upload", async () => {
    const who = await owner(); const held = gate(); const release = gate();
    const freezing = sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${who.userId}`}))`; held.resolve(); await release.promise;
      await tx`update users set frozen_at=now(),freeze_reason='Earlier freeze',access_version=1 where id=${who.userId}`;
    });
    await held.promise;
    const opening = publicUpload(who).catch((error: unknown) => error);
    try { await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]); }
    finally { release.resolve(); await freezing; }
    expect(await opening).toMatchObject({ code: "account_frozen" });
    const [grant] = await sql`select count(*)::int as count from upload_grants where user_id=${who.userId}`;
    expect(grant).toEqual({ count: 0 });
  });

  it("holds its actor admission through the grant write before a competing freeze can commit", async () => {
    const who = await owner(); const held = gate(); const release = gate();
    const holding = sql.begin(async (tx) => { await tx`select id from users where id=${who.userId} for update`; held.resolve(); await release.promise; });
    await held.promise; const opening = publicUpload(who);
    let freezing: Promise<void> | null = null;
    try {
      await waitUntilBlockedOn(sql, ['insert into "upload_grants"']);
      freezing = freeze(who);
      await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]);
    } finally { release.resolve(); await holding; }
    const accepted = await opening; if (freezing !== null) await freezing;
    const [grant] = await sql`select voided_at from upload_grants where storage_key=${accepted.key}`;
    expect(grant).toEqual({ voided_at: null });
  });
});
