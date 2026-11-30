// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { call, useInternalApp } from "./internal-api-harness.js";
import { waitUntilBlockedOn } from "./lock-probe.js";
import { db, fingerprint, insertAccountOperation, observeAccountEffects, writeAccountRestriction } from "@breatic/core";
import type { AccountManagementDecision } from "@breatic/core";

const suite = useInternalApp("internal-api-account-management");
const grant = { command: "set_ordinary_grant", reason: "Support requested", expectedRevision: null, expectedStoredTier: "base", tier: "pro", expiresAt: "2099-01-01T00:00:00.000Z", entryTimezone: "UTC" };
const freeze = { command: "freeze" as const, reason: "Support requested", expectedRevision: 0 };

/** Insert an account without touching other users' facts. */
async function account(): Promise<string> {
  const id = randomUUID();
  await suite.sql`insert into users(id,email) values(${id},${`${id}@example.test`})`;
  return id;
}

/** The internal account endpoint is never on the public listener. */
function path(id: string): string { return `/internal/v1/accounts/${id}/account-management`; }

describe("signed account management", () => {
  it("uses one canonical account identity for upper and lower case signed paths", async () => {
    const id = randomUUID().replace(/^./, "a");
    await suite.sql`insert into users(id,email) values(${id},${`${id}@example.test`})`;
    const key = `bo-${randomUUID()}`;
    const result = await call(suite.baseUrl, path(id.toUpperCase()), { body: freeze, idempotencyKey: key });
    expect(result.status).toBe(200);
    expect(result.json.decision.operation.accountId).toBe(id);
    const replay = await call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: key });
    expect(replay.status).toBe(200); expect(replay.json.decision).toEqual(result.json.decision);
  });
  it("retains only confirmed cleanup stages across stale and concurrent observations", async () => {
    const id = await account();
    const key = `bo-${randomUUID()}`;
    const recordedAt = new Date().toISOString();
    const before = { userId: id, storedTier: "base" as const, restriction: { frozenAt: null, reason: null, accessVersion: 0, revision: 0 }, ordinaryGrant: null };
    const original: AccountManagementDecision = { status: "applied", command: "freeze", operation: { key, accountId: id, adminId: "admin_7", requestHash: fingerprint("POST", "/internal/v1/accounts/:userId/account-management", id, freeze), recordedAt }, before,
      after: { ...before, restriction: { frozenAt: recordedAt, reason: freeze.reason, accessVersion: 1, revision: 1 } } };
    await db.transaction(async tx => {
      await writeAccountRestriction(id, original.after.restriction, tx);
      await insertAccountOperation({ userId: id, adminId: "admin_7", hash: original.operation.requestHash, body: freeze, result: { decision: original, effects: { status: "pending", cutoffVersion: 1 } } }, tx);
    });
    const saved = await call(suite.baseUrl, `/internal/v1/account-management-operations/${key}`);
    expect(saved.status).toBe(200);
    expect(saved.json.effects.progress).toEqual({ sessions: false, tasks: false, agent: false, connections: false });
    const first = await observeAccountEffects(key, { sessions: true, tasks: false, agent: false, connections: false });
    expect(first).toMatchObject({ decision: original, effects: { status: "pending", progress: { sessions: true, tasks: false, agent: false, connections: false } } });
    await Promise.all([
      observeAccountEffects(key, { sessions: false, tasks: true, agent: false, connections: false }),
      observeAccountEffects(key, { sessions: false, tasks: false, agent: true, connections: true }),
    ]);
    const read = await call(suite.baseUrl, `/internal/v1/account-management-operations/${key}`);
    expect(read.json).toMatchObject({ decision: original, effects: { status: "completed", progress: { sessions: true, tasks: true, agent: true, connections: true } } });
    const stale = await observeAccountEffects(key, { sessions: false, tasks: false, agent: false, connections: false });
    expect(stale).toEqual(read.json);
  });
  it("reads current restriction, effective membership and retained grant facts", async () => {
    const id = await account();
    const read = await call(suite.baseUrl, path(id));
    expect(read.status).toBe(200);
    expect(read.json).toMatchObject({ account: { id, deletedAt: null }, snapshot: { userId: id, storedTier: "base", restriction: { frozenAt: null, reason: null, accessVersion: 0, revision: 0 }, ordinaryGrant: null }, reading: { effectiveTier: "base" } });
  });

  it("commits one freeze decision and replays it without incrementing twice", async () => {
    const id = await account();
    const key = `bo-${randomUUID()}`;
    const first = await call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: key });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ decision: { status: "applied", command: "freeze", operation: { key, accountId: id }, after: { restriction: { accessVersion: 1, revision: 1, reason: freeze.reason } } }, effects: { cutoffVersion: 1 } });
    const repeated = await call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: key });
    expect(repeated.status).toBe(200);
    expect(repeated.json.decision).toEqual(first.json.decision);
    const rows = await suite.sql`select access_version,account_revision,freeze_reason from users where id=${id}`;
    expect(rows).toEqual([{ access_version: 1, account_revision: 1, freeze_reason: freeze.reason }]);
    const count = await suite.sql`select count(*)::int as n from account_management_operations where key=${key}`;
    expect(count).toEqual([{ n: 1 }]);
  });

  it("checks request body, signer and target under an already used key", async () => {
    const id = await account();
    const other = await account();
    const key = `bo-${randomUUID()}`;
    expect((await call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: key })).status).toBe(200);
    for (const [target, body, admin] of [[id, { ...freeze, reason: "Changed" }, "admin_7"], [id, freeze, "another-admin"], [other, freeze, "admin_7"]] as const) {
      const refused = await call(suite.baseUrl, path(target), { body, admin, idempotencyKey: key });
      expect(refused.status).toBe(409);
      expect(refused.json).toEqual({ code: "idempotency_conflict" });
    }
  });

  it("serializes concurrent deliveries under the same immutable key", async () => {
    const id = await account();
    const key = `bo-${randomUUID()}`;
    let release = (): void => {};
    let locked = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const held = new Promise<void>((resolve) => { locked = resolve; });
    const blocker = suite.sql.begin(async (sql) => {
      await sql`select pg_advisory_xact_lock(hashtext(${`account-management:${key}`}))`;
      locked();
      await gate;
    });
    await held;
    const one = call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: key });
    const two = call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: key });
    try { await waitUntilBlockedOn(suite.sql, ["pg_advisory_xact_lock"], 2); } finally { release(); }
    await blocker;
    const replies = await Promise.all([one, two]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect(replies[0].json.decision).toEqual(replies[1].json.decision);
    expect(await suite.sql`select count(*)::int as n from account_management_operations where key=${key}`).toEqual([{ n: 1 }]);
  });

  it("restores with the current restriction revision and never rewinds access", async () => {
    const id = await account();
    expect((await call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: `bo-${randomUUID()}` })).status).toBe(200);
    const restored = await call(suite.baseUrl, path(id), { body: { command: "restore", reason: "Verified", expectedRevision: 1 }, idempotencyKey: `bo-${randomUUID()}` });
    expect(restored.status).toBe(200);
    expect(restored.json).toMatchObject({ decision: { status: "applied", after: { restriction: { frozenAt: null, reason: null, accessVersion: 1, revision: 2 } } }, effects: { status: "completed", cutoffVersion: null } });
  });

  it("stores only one decision when two commands observed the same account revision", async () => {
    const id = await account();
    let release = (): void => {};
    let locked = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const held = new Promise<void>((resolve) => { locked = resolve; });
    const blocker = suite.sql.begin(async (sql) => {
      await sql`select id from users where id=${id} for update`;
      locked();
      await gate;
    });
    await held;
    const one = call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: `bo-${randomUUID()}` });
    const two = call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: `bo-${randomUUID()}` });
    try { await waitUntilBlockedOn(suite.sql, ["users", "for update"], 1); } finally { release(); }
    await blocker;
    const replies = await Promise.all([one, two]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect(replies.map((reply) => reply.json.decision.status).sort()).toEqual(["applied", "refused"]);
    expect(replies.find((reply) => reply.json.decision.status === "refused")?.json.decision.code).toBe("revision_conflict");
  });

  it("sets and revokes an explicit grant while keeping the tombstone", async () => {
    const id = await account();
    const saved = await call(suite.baseUrl, path(id), { body: grant, idempotencyKey: `bo-${randomUUID()}` });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ decision: { status: "applied", after: { ordinaryGrant: { tier: "pro", revision: 1, revokedAt: null } } } });
    expect((await call(suite.baseUrl, path(id))).json.reading.effectiveTier).toBe("pro");
    const revoked = await call(suite.baseUrl, path(id), { body: { command: "revoke_ordinary_grant", expectedRevision: 1, reason: "Corrected" }, idempotencyKey: `bo-${randomUUID()}` });
    expect(revoked.status).toBe(200);
    expect(revoked.json).toMatchObject({ decision: { status: "applied", after: { ordinaryGrant: { tier: "pro", revision: 2 } } } });
    const read = await call(suite.baseUrl, path(id));
    expect(read.json.reading.effectiveTier).toBe("base");
    expect(read.json.snapshot.ordinaryGrant.revokedAt).toBe(revoked.json.decision.operation.recordedAt);
    expect(await suite.sql`select count(*)::int as n from ordinary_membership_grants where user_id=${id}`).toEqual([{ n: 1 }]);
  });

  it("reads immutable history and operation without replaying any effects", async () => {
    const id = await account();
    const key = `bo-${randomUUID()}`;
    const saved = await call(suite.baseUrl, path(id), { body: grant, idempotencyKey: key });
    expect(saved.status).toBe(200);
    const read = await call(suite.baseUrl, `/internal/v1/account-management-operations/${key}`);
    expect(read.status).toBe(200);
    expect(read.json).toEqual(saved.json);
    const history = await call(suite.baseUrl, `${path(id)}-history?page=1&pageSize=25`);
    expect(history.status).toBe(200);
    expect(history.json).toMatchObject({ page: 1, pageSize: 25, hasMore: false, operations: [saved.json] });
  });

  it("retains deleted-account history and refuses mutation", async () => {
    const id = await account();
    await suite.sql`update users set deleted_at=now() where id=${id}`;
    const read = await call(suite.baseUrl, path(id));
    expect(read.status).toBe(200);
    const saved = await call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: `bo-${randomUUID()}` });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ decision: { status: "refused", code: "account_deleted" }, effects: { status: "not_required", cutoffVersion: null } });
  });

  it("sorts the complete matching set by effective membership before paging", async () => {
    for (let n = 0; n < 26; n++) await account();
    const id = await account();
    await suite.sql`update users set created_at='2000-01-01T00:00:00Z' where id=${id}`;
    await suite.sql`insert into ordinary_membership_grants(user_id,tier,expires_at,entry_timezone,revision,granted_at,last_operation_key)
      values(${id},'team','2099-01-01T00:00:00Z','UTC',1,now(),${`bo-${randomUUID()}`})`;
    const page = await call(suite.baseUrl, "/internal/v1/account-management/accounts?page=1&pageSize=25&sort=membership_tier&dir=desc");
    expect(page.status).toBe(200);
    expect(page.json).toMatchObject({ page: 1, pageSize: 25, hasMore: true });
    expect(page.json.accounts).toHaveLength(25);
    expect(page.json.accounts[0]).toMatchObject({ id, membershipTier: "team" });
    const exact = await call(suite.baseUrl, `/internal/v1/account-management/accounts?page=1&pageSize=25&email=${encodeURIComponent(`${id}@example.test`)}`);
    expect(exact.status).toBe(200);
    expect(exact.json.accounts).toHaveLength(1);
    expect(exact.json.accounts[0].id).toBe(id);
    const partial = await call(suite.baseUrl, `/internal/v1/account-management/accounts?page=1&pageSize=25&email=${id}`);
    expect(partial.status).toBe(200);
    expect(partial.json.accounts).toEqual([]);
  });
});
