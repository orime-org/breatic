// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { env, initCore, loadLocales } from "@breatic/core";
import { ackCompletionsAtIngest, pullCompletionsAtIngest, verifyUploadTicket, workflowInstanceId, type LeasedCompletion } from "@breatic/shared";
import { createCompletionInbox } from "@server/modules/completion-inbox/completion-inbox.js";
import { ACCOUNT_FROZEN_STOP } from "@server/agent/account-run-access.js";
import { saveToStorageFor } from "@server/agent/save-to-storage.js";
import { pendingAfterReply, settleAfterReply } from "@server/utils/after-reply.js";

let sql: ReturnType<typeof postgres>;
let peer: Server;
let base: string;
const pendingStarts: Array<(upload: StartedUpload) => void> = [];
const starts: StartedUpload[] = [];
const messages: LeasedCompletion[] = [];
const acknowledged: string[] = [];
const terminated: string[] = [];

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

beforeAll(async () => {
  peer = createServer((req, res) => { void answer(req, res).catch((error: unknown) => { res.writeHead(500).end(String(error)); }); });
  await new Promise<void>((resolve) => peer.listen(0, "127.0.0.1", resolve));
  const address = peer.address(); if (address === null || typeof address === "string") throw new Error("No loopback peer address");
  base = `http://127.0.0.1:${address.port}`;
  appendFileSync("/private/tmp/backoffice189-upload-peer-resources.jsonl", `${JSON.stringify({ event: "listen", pid: process.pid, base, at: new Date().toISOString() })}\n`);
  initCore({ ...process.env, INGEST_BASE_URL: base }); loadLocales(); sql = postgres(inject("DATABASE_URL"), { max: 4 });
});
afterAll(async () => {
  await settleAfterReply(); await sql?.end({ timeout: 1 });
  peer.closeAllConnections(); await new Promise<void>((resolve, reject) => peer.close((error) => error ? reject(error) : resolve()));
  appendFileSync("/private/tmp/backoffice189-upload-peer-resources.jsonl", `${JSON.stringify({ event: "closed", pid: process.pid, base, at: new Date().toISOString() })}\n`);
});

describe("accepted uploads preserve real grant and completion registration after freeze", () => {
  it("ends frozen Agent waiting before the original completion registers exactly one asset and Project reference", async () => {
    const who = await owner(); const waits = inbox(); const stop = new AbortController(); const hash = randomUUID().replaceAll("-", "").repeat(2);
    const result = saveToStorageFor({ ...who, waits })("https://images.example.test/accepted.png", stop.signal).catch((error: unknown) => error);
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
    const result = saveToStorageFor({ ...who, waits })("https://images.example.test/stopped.png", stop.signal).catch((error: unknown) => error);
    const upload = await started(); stop.abort(reason); stop.abort(ACCOUNT_FROZEN_STOP); expect(await result).toBe(reason);
    await complete(upload, waits, "b".repeat(64)); await settleAfterReply();
    const [grant] = await sql`select consumed_at,voided_at is not null as voided from upload_grants where storage_key=${upload.storageKey}`;
    expect(grant).toEqual({ consumed_at: null, voided: true });
    const [assets] = await sql`select count(*)::int as count from studio_assets where studio_id=${who.studioId} and deleted_at is null`;
    expect(assets).toEqual({ count: 0 });
  });
});
