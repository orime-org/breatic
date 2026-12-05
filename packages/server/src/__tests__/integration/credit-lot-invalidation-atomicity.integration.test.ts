// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { beforeEach, describe, expect, inject, it } from "vitest";
import { initCore } from "@breatic/core";
import { call, COMMERCE_SECRET, initInternalCore, SECRET, useInternalApp } from "./internal-api-harness.js";
import { waitUntilBlockedOn } from "./lock-probe.js";
import { chargeNow } from "./studio-credit-fixtures.js";
import { grantKey, GRANT_ADMIN } from "./operator-credit-grant-fixtures.js";
import { appliedInvalidation, expectInvalidation, invalidationBody, invalidationOperationPath, lotSnapshot, postInvalidation, seedInvalidationLot } from "./credit-lot-invalidation-fixtures.js";
import type { Sql } from "./credit-lot-invalidation-fixtures.js";

const suite = useInternalApp("credit-lot-invalidation-atomicity");
beforeEach(() => { initInternalCore(); });

/** Hold one known row in an independent connection, optionally changing it before release. */
async function holdRow(table: "credit_lots" | "studio_credit_debts", id: string, change?: (sql: Sql) => Promise<unknown>): Promise<() => Promise<void>> {
  const gate = postgres(inject("DATABASE_URL"), { max: 1, prepare: false, connection: { application_name: "credit-invalidation-lock-gate" } });
  let release: () => void = () => {}; let acquired: () => void = () => {};
  const taken = new Promise<void>((resolve) => { acquired = resolve; }); const allowed = new Promise<void>((resolve) => { release = resolve; });
  const pending = gate.begin(async (tx) => {
    await tx`select * from ${tx(table)} where ${tx(table === "credit_lots" ? "id" : "studio_id")}=${id} for update`;
    if (change) await change(tx as unknown as Sql);
    acquired(); await allowed;
  });
  try { await Promise.race([taken, pending.then(() => { throw new Error("Gate completed before obtaining its row"); })]); }
  catch (error) { release(); await pending.catch(() => {}); await gate.end({ timeout: 1 }); throw error; }
  return async (): Promise<void> => { release(); try { await pending; } finally { await gate.end({ timeout: 1 }); } };
}

/** Inject a real failure at one approved transaction write and always remove it. */
async function failWrite(sql: Sql, table: string, predicate: string, work: () => Promise<void>): Promise<void> {
  const name = `invalidation_fail_${randomUUID().replaceAll("-", "")}`;
  await sql.unsafe(`create function ${name}() returns trigger language plpgsql as $$ begin if ${predicate} then raise exception 'injected invalidation transaction failure'; end if; return NEW; end $$`);
  try {
    await sql.unsafe(`create trigger ${name} before insert or update on ${table} for each row execute function ${name}()`);
    try { await work(); } finally { await sql.unsafe(`drop trigger ${name} on ${table}`); }
  } finally { await sql.unsafe(`drop function ${name}()`); }
}

describe("credit lot invalidation transaction invariants and observed concurrency", () => {
  it("installs its operation table through real product migrations", async () => {
    expect(await suite.sql`select to_regclass('credit_lot_invalidation_operations')::text as relation`).toEqual([{ relation: "credit_lot_invalidation_operations" }]);
  });

  it.each(["credit_lots", "credit_ledger", "credit_lot_invalidation_operations", "commerce_outbox"])("rolls back lot, ledger, operation and mirror together if %s fails", async (table) => {
    expect(await suite.sql`select to_regclass('credit_lot_invalidation_operations')::text as relation`).toEqual([{ relation: "credit_lot_invalidation_operations" }]);
    initCore({ ...process.env, CHARGING_ENABLED: "true", COMMERCE_API_URL: "http://127.0.0.1:1", COMMERCE_API_SECRET: COMMERCE_SECRET, INTERNAL_API_ENABLED: "true", INTERNAL_API_SECRET: SECRET });
    const fx = await seedInvalidationLot(suite); const body = await invalidationBody(suite.sql, fx.lotId); const key = grantKey();
    const lot = await suite.sql`select * from credit_lots where id=${fx.lotId}`;
    const ledger = await suite.sql`select * from credit_ledger where lot_id=${fx.lotId} order by id`;
    const mirror = await suite.sql`select * from commerce_outbox where aggregate_key=${`lot:${fx.lotId}`} order by seq`;
    const predicate = table === "credit_lots" ? `NEW.id='${fx.lotId}' AND NEW.lifecycle='invalidated'`
      : table === "credit_ledger" ? `NEW.lot_id='${fx.lotId}' AND NEW.entry_type='invalidation'`
        : table === "commerce_outbox" ? `NEW.aggregate_key='lot:${fx.lotId}' AND NEW.payload->>'lifecycle'='invalidated'` : `NEW.key='${key}'`;
    await failWrite(suite.sql, table, predicate, async () => { expect((await postInvalidation(suite, fx.lotId, key, body)).status).toBe(500); });
    expect(await suite.sql`select * from credit_lots where id=${fx.lotId}`).toEqual(lot);
    expect(await suite.sql`select * from credit_ledger where lot_id=${fx.lotId} order by id`).toEqual(ledger);
    expect(await suite.sql`select * from commerce_outbox where aggregate_key=${`lot:${fx.lotId}`} order by seq`).toEqual(mirror);
    expect(await suite.sql`select key from credit_lot_invalidation_operations where key=${key}`).toEqual([]);
    expect((await call(suite.baseUrl, invalidationOperationPath(key), { admin: GRANT_ADMIN })).status).toBe(404);
    await expectInvalidation(suite.sql, fx, key, body, appliedInvalidation(await postInvalidation(suite, fx.lotId, key, body)));
  });

  it("observes both identical-key writers waiting before committing one decision", async () => {
    const fx = await seedInvalidationLot(suite); const body = await invalidationBody(suite.sql, fx.lotId); const key = grantKey();
    const gate = postgres(inject("DATABASE_URL"), { max: 1, prepare: false });
    let unlock: () => void = () => {}; let acquired: () => void = () => {};
    const held = new Promise<void>(resolve => { acquired = resolve; }); const release = new Promise<void>(resolve => { unlock = resolve; });
    const holding = gate.begin(async tx => { await tx`select pg_advisory_xact_lock(hashtext(${`credit-lot-invalidation:${key}`}))`; acquired(); await release; });
    await held;
    const first = postInvalidation(suite, fx.lotId, key, body); const second = postInvalidation(suite, fx.lotId, key, body);
    try { await waitUntilBlockedOn(suite.sql, ["pg_advisory_xact_lock"], 2); }
    finally { unlock(); await holding; await gate.end({ timeout: 1 }); }
    const result = appliedInvalidation(await first); expect(appliedInvalidation(await second)).toEqual(result);
    await expectInvalidation(suite.sql, fx, key, body, result);
  });

  it("takes the Studio debt row before the target lot row", async () => {
    const fx = await seedInvalidationLot(suite); const body = await invalidationBody(suite.sql, fx.lotId);
    await suite.sql`insert into studio_credit_debts(studio_id,amount) values(${fx.studioId},0) on conflict do nothing`;
    const release = await holdRow("studio_credit_debts", fx.studioId); const pending = postInvalidation(suite, fx.lotId, grantKey(), body);
    const probe = postgres(inject("DATABASE_URL"), { max: 1, prepare: false });
    try {
      await waitUntilBlockedOn(suite.sql, ["studio_credit_debts", "for update"]);
      await probe.begin(async tx => { await tx`set local lock_timeout='1s'`; expect(await tx`select id from credit_lots where id=${fx.lotId} for update`).toEqual([{ id: fx.lotId }]); });
    } finally { await probe.end({ timeout: 1 }); await release(); }
    expect(appliedInvalidation(await pending).invalidatedCredits).toBe("100.000000");
  });

  it("refuses a prior snapshot after the observed charge commits first", async () => {
    const fx = await seedInvalidationLot(suite); const body = await invalidationBody(suite.sql, fx.lotId);
    await suite.sql`insert into studio_credit_debts(studio_id,amount) values(${fx.studioId},0) on conflict do nothing`;
    const release = await holdRow("credit_lots", fx.lotId);
    const charging = chargeNow({ projectId: fx.projectId, actorUserId: fx.userId, amount: 30, referenceId: randomUUID() });
    try {
      await waitUntilBlockedOn(suite.sql, ["credit_lots", "for update"]);
      const invalidating = postInvalidation(suite, fx.lotId, grantKey(), body);
      await waitUntilBlockedOn(suite.sql, ["studio_credit_debts", "for update"]);
      await release();
      expect(await charging).toMatchObject({ charged: "30.000000", shortfall: "0.000000" });
      const refused = await invalidating; expect(refused.status).toBe(200); expect(refused.json).toMatchObject({ status: "refused", code: "snapshot_changed" });
    } finally { await release(); }
    expect((await lotSnapshot(suite.sql, fx.lotId)).remainingCredits).toBe("70.000000");
    expect(await suite.sql`select id from credit_ledger where lot_id=${fx.lotId} and entry_type='invalidation'`).toEqual([]);
  });

  it("keeps the observed post-invalidation charge out of the invalidated lot", async () => {
    const fx = await seedInvalidationLot(suite); const body = await invalidationBody(suite.sql, fx.lotId);
    await suite.sql`insert into studio_credit_debts(studio_id,amount) values(${fx.studioId},0) on conflict do nothing`;
    const release = await holdRow("credit_lots", fx.lotId);
    const invalidating = postInvalidation(suite, fx.lotId, grantKey(), body);
    try {
      await waitUntilBlockedOn(suite.sql, ["credit_lots", "for update"]);
      const charging = chargeNow({ projectId: fx.projectId, actorUserId: fx.userId, amount: 30, referenceId: randomUUID() });
      await waitUntilBlockedOn(suite.sql, ["studio_credit_debts", "for update"]);
      await release();
      expect(appliedInvalidation(await invalidating).invalidatedCredits).toBe("100.000000");
      expect(await charging).toMatchObject({ charged: "0.000000", shortfall: "30.000000" });
    } finally { await release(); }
    expect(await suite.sql`select amount::text from studio_credit_debts where studio_id=${fx.studioId}`).toEqual([{ amount: "30.000000" }]);
    expect(await suite.sql`select id from credit_ledger where lot_id=${fx.lotId} and entry_type='spend'`).toEqual([]);
  });

  it("rechecks a changed designation after the lot lock without chasing the newly designated Studio", async () => {
    const fx = await seedInvalidationLot(suite); const body = await invalidationBody(suite.sql, fx.lotId);
    const [studio] = await suite.sql<{ id: string }[]>`insert into studios(created_by_user_id,slug,type,name) values(${fx.userId},${randomUUID()},'team','New designation') returning id`;
    const newId = studio!.id; await suite.sql`insert into studio_members(studio_id,user_id,role) values(${newId},${fx.userId},'admin')`;
    await suite.sql`insert into studio_credit_debts(studio_id,amount) values(${newId},0)`;
    const otherRelease = await holdRow("studio_credit_debts", newId);
    const release = await holdRow("credit_lots", fx.lotId, async tx => tx`update credit_lots set designated_studio_id=${newId} where id=${fx.lotId}`);
    const pending = postInvalidation(suite, fx.lotId, grantKey(), body);
    try {
      await waitUntilBlockedOn(suite.sql, ["credit_lots", "for update"]); await release();
      const result = await pending;
      expect(result.status).toBe(200); expect(result.json).toMatchObject({ status: "refused", code: "snapshot_changed" });
      expect((await lotSnapshot(suite.sql, fx.lotId)).designatedStudioId).toBe(newId);
    } finally { await release(); await otherRelease(); }
  });
});
