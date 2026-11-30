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
  it("drives committed freeze cleanup and preserves new work on original-key replay after restore", async () => {
    const id = await account();
    const studioId = randomUUID(); const projectId = randomUUID(); const spaceId = randomUUID();
    const pending = randomUUID(); const running = randomUUID(); const timeline = randomUUID();
    await suite.sql`insert into studios(id,name,slug,type,created_by_user_id) values(${studioId},'Cleanup',${`c-${studioId}`},'personal',${id})`;
    await suite.sql`insert into projects(id,name,slug,studio_id,created_by_user_id) values(${projectId},'Cleanup',${`c-${projectId}`},${studioId},${id})`;
    for (const [taskId,status] of [[pending,"pending"],[running,"running"]]) await suite.sql`insert into tasks(id,user_id,project_id,space_id,task_type,mode,params,admitted_access_version,status,started_at) values(${taskId!},${id},${projectId},${spaceId},'image','append','{}',0,${status!},${status === "running" ? new Date() : null})`;
    await suite.sql`insert into timeline_executions(id,project_id,space_id,actor_user_id,kind,engine,action_id,input,input_hash,deadline_at,origin,admitted_access_version,status) values(${timeline},${projectId},${spaceId},${id},'web_animation_create','deepseek',${randomUUID()},'{}','hash',now()+interval '2 hours','web_animation_space',0,'queued')`;
    const key = `bo-${randomUUID()}`;
    const frozen = await call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: key });
    expect(frozen.status).toBe(200);
    expect(await suite.sql`select status from tasks where id=${pending}`).toEqual([{ status: "cancelled" }]);
    expect(await suite.sql`select status from tasks where id=${running}`).toEqual([{ status: "running" }]);
    expect(await suite.sql`select status from timeline_executions where id=${timeline}`).toEqual([{ status: "cancelled" }]);
    expect(frozen.json.effects).toMatchObject({ status: "completed", progress: { sessions: true, tasks: true, agent: true, connections: true } });
    const restored = await call(suite.baseUrl, path(id), { body: { command: "restore", reason: "Verified", expectedRevision: 1 }, idempotencyKey: `bo-${randomUUID()}` });
    expect(restored.status).toBe(200);
    const current = randomUUID();
    await suite.sql`insert into tasks(id,user_id,project_id,space_id,task_type,mode,params,admitted_access_version,status) values(${current},${id},${projectId},${spaceId},'image','append','{}',1,'pending')`;
    const replay = await call(suite.baseUrl, path(id), { body: freeze, idempotencyKey: key });
    expect(replay.status).toBe(200); expect(replay.json.decision).toEqual(frozen.json.decision);
    expect(await suite.sql`select status from tasks where id=${current}`).toEqual([{ status: "pending" }]);
  });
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
    const original = await suite.sql<{ id: string }[]>`select id from users where deleted_at is null`;
    await suite.sql`update users set deleted_at=now() where deleted_at is null`;
    try {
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
    } finally {
      await suite.sql`update users set deleted_at=null where id=any(${original.map(row => row.id)}::uuid[])`;
    }
  });
  it("preserves the original account cohort ordering and identity through the signed list", async () => {
    const cohortId = (n: number) => `15000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const ids = Array.from({ length: 32 }, (_, index) => cohortId(index + 1));
    const original = await suite.sql<{ id: string }[]>`select id from users where deleted_at is null`;
    await suite.sql`update users set deleted_at=now() where deleted_at is null`;
    const tiers = ["base", "pro", "team", "self_hosted", "enterprise"];
    const rows = ids.map((id, index) => ({ id, email: `sort150-${String(index + 1).padStart(2, "0")}@example.invalid`, membership_tier: tiers[index % 5]!, created_at: new Date(Date.UTC(2026, 9, 1 + Math.floor(index / 2))) }));
    await suite.sql`insert into users ${suite.sql(rows, "id", "email", "membership_tier", "created_at")}`;
    try {
      const [studio] = await suite.sql<{ id: string }[]>`insert into studios(created_by_user_id,slug,type,name,avatar_url) values(${cohortId(1)},'account-sort-150','personal','Sorting owner','https://example.invalid/avatar.png') returning id`;
      await suite.sql`insert into studios(created_by_user_id,slug,type,name) values(${cohortId(1)},'account-sort-team','team','Not personal identity')`;
      await suite.sql`insert into studios(created_by_user_id,slug,type,name,deleted_at) values(${cohortId(2)},'account-sort-gone','personal','Gone identity',now())`;
      await suite.sql`insert into studios(created_by_user_id,slug,type,name) values(${cohortId(2)},'account-sort-live','personal','Live identity')`;
      for (const number of [9001, 9002]) await suite.sql`insert into projects(id,name,studio_id,created_by_user_id,slug) values(${cohortId(number)},'Sorting project',${studio!.id},${cohortId(1)},${`sort-${number}`})`;
      const opens = ids.flatMap((userId, index) => index % 5 === 0 ? [] : [{ user_id: userId, project_id: cohortId(9001), last_opened_at: new Date(Date.UTC(2026, 10, 1 + index % 3, index % 7)) }]);
      await suite.sql`insert into project_last_opened ${suite.sql(opens, "user_id", "project_id", "last_opened_at")}`;
      await suite.sql`insert into project_last_opened(user_id,project_id,last_opened_at) values(${cohortId(3)},${cohortId(9002)},'2026-11-04T00:00:00Z')`;
      const base = "/internal/v1/account-management/accounts?pageSize=25";
      for (const [sort, dir, first] of [["created_at", "desc", [32,31,30]], ["created_at", "asc", [2,1,4]], ["last_opened_at", "desc", [3,27,12]], ["last_opened_at", "asc", [22,10,25]], ["membership_tier", "desc", [30,25,20]], ["membership_tier", "asc", [31,26,21]]] as const) {
        const answer = await call(suite.baseUrl, `${base}&page=1&sort=${sort}&dir=${dir}`);
        expect(answer.status).toBe(200);
        expect(answer.json.accounts.slice(0,3).map((row: { id: string }) => row.id)).toEqual(first.map(cohortId));
        expect(new Set(answer.json.accounts.map((row: { id: string }) => row.id)).size).toBe(25);
      }
      for (const dir of ["asc", "desc"]) {
        const answer = await call(suite.baseUrl, `${base}&page=2&sort=last_opened_at&dir=${dir}`);
        expect(answer.status).toBe(200);
        expect(answer.json.accounts.map((row: { id: string }) => row.id)).toEqual([31,26,21,16,11,6,1].map(cohortId));
        expect(answer.json.accounts.every((row: { lastOpenedAt: unknown }) => row.lastOpenedAt === null)).toBe(true);
      }
      const identity = await call(suite.baseUrl, `${base}&page=1&email=sort150-01%40example.invalid`);
      expect(identity.json.accounts).toHaveLength(1);
      expect(identity.json.accounts[0]).toMatchObject({ id: cohortId(1), name: "Sorting owner", slug: "account-sort-150", avatarUrl: "https://example.invalid/avatar.png" });
      const liveIdentity = await call(suite.baseUrl, `${base}&page=1&email=sort150-02%40example.invalid`);
      expect(liveIdentity.json.accounts[0]).toMatchObject({ name: "Live identity", slug: "account-sort-live" });
      const absentIdentity = await call(suite.baseUrl, `${base}&page=1&email=sort150-03%40example.invalid`);
      expect(absentIdentity.json.accounts[0]).toMatchObject({ name: null, slug: null, avatarUrl: null });
      const micros = Array.from({ length: 125 }, (_, index) => ({ id: cohortId(5001 + index), email: `micros-${index}@example.invalid`, created_at: `2026-11-30T00:00:00.${String(index + 1).padStart(6,"0")}Z` }));
      await suite.sql`insert into users ${suite.sql(micros, "id", "email", "created_at")}`;
      const afterBatchBoundary = await call(suite.baseUrl, `${base}&page=5&sort=membership_tier&dir=asc`);
      expect(afterBatchBoundary.status).toBe(200);
      expect(afterBatchBoundary.json.accounts.map((row: { id: string }) => row.id)).toEqual(Array.from({ length: 25 }, (_, index) => cohortId(5025 - index)));
    } finally {
      await suite.sql`delete from project_last_opened where user_id=any(${ids}::uuid[])`;
      await suite.sql`delete from projects where id=any(${[cohortId(9001),cohortId(9002)]}::uuid[])`;
      await suite.sql`delete from studios where created_by_user_id=any(${ids}::uuid[])`;
      await suite.sql`delete from users where id=any(${[...ids,...Array.from({length:125},(_,index)=>cohortId(5001+index))]}::uuid[])`;
      await suite.sql`update users set deleted_at=null where id=any(${original.map(row => row.id)}::uuid[])`;
    }
  });
});
