// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { db, initCore, readAccountAccess, withActorAdmission, tryLockActorAccess, setSession, getSession, getRedis, revokeSessionsBefore } from "@breatic/core";
import { waitUntilBlockedOn } from "./lock-probe.js";

let sql: ReturnType<typeof postgres>;
let redis: ReturnType<typeof getRedis>;

/** A test-owned gate whose promise executor installs its release synchronously. */
function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Insert the account whose access facts a test owns. */
async function account(): Promise<string> {
  const id = randomUUID();
  await sql`insert into users (id, email) values (${id}, ${`${id}@example.test`})`;
  return id;
}

beforeAll(() => {
  initCore(process.env);
  sql = postgres(inject("DATABASE_URL"), { max: 5 });
  redis = getRedis();
});
afterAll(async () => { await redis?.quit(); await sql?.end({ timeout: 1 }); });

describe("durable account access and actor admission", () => {
  it("reads live, frozen, restored, deleted and absent identities without administrator reasons", async () => {
    const id = await account();
    expect(await readAccountAccess(id)).toEqual({ status: "active", accessVersion: 0 });
    await sql`update users set frozen_at=now(), freeze_reason='private test reason', access_version=1 where id=${id}`;
    expect(await readAccountAccess(id)).toEqual({ status: "frozen", accessVersion: 1 });
    await sql`update users set frozen_at=null, freeze_reason=null where id=${id}`;
    expect(await readAccountAccess(id)).toEqual({ status: "active", accessVersion: 1 });
    await sql`update users set deleted_at=now() where id=${id}`;
    expect(await readAccountAccess(id)).toEqual({ status: "gone", accessVersion: null });
    expect(await readAccountAccess(randomUUID())).toEqual({ status: "gone", accessVersion: null });
  });

  it("rejects an old version after restoration and admits only the current version", async () => {
    const id = await account();
    await sql`update users set access_version=3 where id=${id}`;
    let called = false;
    await expect(withActorAdmission(id, async () => { called = true; return "old"; }, 2)).rejects.toMatchObject({ code: "session_ended" });
    expect(called).toBe(false);
    expect(await withActorAdmission(id, async (_tx, identity) => identity, 3)).toEqual({ userId: id, accessVersion: 3 });
  });

  it("waits behind a freeze on the existing actor lock and then refuses admission", async () => {
    const id = await account();
    const entered = gate();
    const release = gate();
    const freeze = sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${id}`}))`;
      await tx`update users set frozen_at=now(), freeze_reason='freeze first', access_version=1 where id=${id}`;
      entered.resolve();
      await release.promise;
    });
    await entered.promise;
    let called = false;
    const attempt = withActorAdmission(id, async () => { called = true; return "accepted"; }).then((result) => ({ result }), (error: unknown) => ({ error }));
    try {
      await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]);
      expect(called).toBe(false);
    } finally {
      release.resolve();
      await freeze;
    }
    expect(await attempt).toMatchObject({ error: { code: "account_frozen" } });
    expect(called).toBe(false);
  });

  it("keeps an admitted short write ahead of a waiting freeze until commit", async () => {
    const id = await account();
    const entered = gate();
    const release = gate();
    const accepted = withActorAdmission(id, async (_tx, identity) => {
      entered.resolve();
      await release.promise;
      return identity;
    }).then((result) => ({ result }), (error: unknown) => { entered.resolve(); return { error }; });
    await entered.promise;
    const freeze = sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${id}`}))`;
      await tx`update users set frozen_at=now(), freeze_reason='admission first', access_version=1 where id=${id}`;
    });
    try {
      await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]);
      expect(await readAccountAccess(id)).toEqual({ status: "active", accessVersion: 0 });
    } finally {
      release.resolve();
      await freeze;
    }
    expect(await accepted).toEqual({ result: { userId: id, accessVersion: 0 } });
    expect(await readAccountAccess(id)).toEqual({ status: "frozen", accessVersion: 1 });
  });

  it("uses the exact same key for nonblocking task pickup and account admission", async () => {
    const id = await account();
    const entered = gate();
    const release = gate();
    const held = sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${id}`}))`;
      entered.resolve(); await release.promise;
    });
    await entered.promise;
    try {
      expect(await db.transaction((tx) => tryLockActorAccess(id, tx))).toBe(false);
      expect(await db.transaction((tx) => tryLockActorAccess(randomUUID(), tx))).toBe(true);
    } finally { release.resolve(); await held; }
    expect(await db.transaction((tx) => tryLockActorAccess(id, tx))).toBe(true);
  });

  it("keeps old sessions invalid after freeze and restore and issues the new exact version", async () => {
    const id = await account();
    const legacy = randomUUID();
    const old = randomUUID();
    const restored = randomUUID();
    await redis.set(`dev:session:${legacy}`, id, "EX", 60);
    await setSession(redis, old, id);
    expect(JSON.parse((await redis.get(`dev:session:${old}`))!)).toEqual({ v: 1, userId: id, accessVersion: 0 });
    expect(await getSession(redis, legacy)).toBe(id);
    await sql`update users set frozen_at=now(), freeze_reason='session test', access_version=1 where id=${id}`;
    await expect(setSession(redis, randomUUID(), id)).rejects.toMatchObject({ code: "account_frozen" });
    expect(await getSession(redis, legacy)).toBeNull();
    expect(await getSession(redis, old)).toBeNull();
    await sql`update users set frozen_at=null, freeze_reason=null where id=${id}`;
    expect(await getSession(redis, old)).toBeNull();
    expect(await getSession(redis, legacy)).toBeNull();
    await setSession(redis, restored, id);
    expect(JSON.parse((await redis.get(`dev:session:${restored}`))!)).toEqual({ v: 1, userId: id, accessVersion: 1 });
    expect(await getSession(redis, restored)).toBe(id);
    await redis.del(`dev:session:${legacy}`, `dev:session:${old}`, `dev:session:${restored}`);
  });

  it("replays a freeze cutoff in real Redis without deleting a restored session", async () => {
    const id = await account();
    const legacy = randomUUID();
    const old = randomUUID();
    const restored = randomUUID();
    await redis.set(`dev:session:${legacy}`, id, "EX", 60);
    await setSession(redis, old, id);
    await sql`update users set access_version=1 where id=${id}`;
    await setSession(redis, restored, id);
    expect(await revokeSessionsBefore(redis, id, 1)).toEqual({});
    expect(await redis.mget(`dev:session:${legacy}`, `dev:session:${old}`, `dev:session:${restored}`)).toEqual([
      null, null, JSON.stringify({ v: 1, userId: id, accessVersion: 1 }),
    ]);
    expect(await revokeSessionsBefore(redis, id, 1)).toEqual({});
    expect(await getSession(redis, restored)).toBe(id);
    await redis.del(`dev:session:${restored}`);
  });
});
