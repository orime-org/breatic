// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { env, getRedis, rawPg } from "@breatic/core";
import { call, useInternalApp, type CallResult } from "./internal-api-harness.js";
import { waitUntilBlockedOn } from "./lock-probe.js";

const suite = useInternalApp("enterprise-account-pages");
const path = "/internal/v1/enterprise-memberships";

/** Return a stable account identity for ordered fixtures. */
function id(n: number): string {
  return `22270000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/** Seed a stable enterprise candidate order in the isolated integration database. */
async function seed(count: number): Promise<void> {
  await suite.sql`insert into users ${suite.sql(Array.from({ length: count }, (_, index) => ({
    id: id(index + 1), email: `enterprise-page-${index + 1}@example.test`,
    membership_tier: "enterprise", created_at: "2026-01-01T00:00:00Z",
  })))}`;
}

/** Seed negotiated membership facts through their complete database contract. */
async function agreement(n: number, expiresAt: string, deleted = false, fallback = "base"): Promise<void> {
  await suite.sql`insert into enterprise_memberships(user_id,expires_at,entry_timezone,contract_number,team_studios,projects_per_studio,concurrent_editors,studio_members,project_members,storage_bytes,fallback_tier,revision,deleted_at)
    values(${id(n)},${expiresAt},'UTC',${`ENT-PAGE-${n}`},8,500,30,200,80,1099511627776,${fallback},1,${deleted ? new Date() : null})`;
}

/** Capture the actual repository statements and archive their measured first/late-page plans. */
async function measuredPages(): Promise<{ first: CallResult; second: CallResult }> {
  const statements: { page: number; query: string; parameters: unknown[] }[] = [];
  const timings: { page: number; milliseconds: number }[] = [];
  const previousDebug = rawPg.options.debug;
  let page = 1;
  rawPg.options.debug = (_connection: number, query: string, parameters: unknown[]): void => {
    if (query.includes('order by "users"."created_at" desc')) statements.push({ page, query, parameters });
  };
  let first: CallResult;
  let second: CallResult;
  try {
    const started = performance.now();
    first = await call(suite.baseUrl, `${path}?page=1&pageSize=25`);
    timings.push({ page, milliseconds: performance.now() - started });
    page = 2;
    const nextStarted = performance.now();
    second = await call(suite.baseUrl, `${path}?page=2&pageSize=25`);
    timings.push({ page, milliseconds: performance.now() - nextStarted });
  } finally {
    rawPg.options.debug = previousDebug;
  }
  const plans: unknown[] = [];
  for (const statement of statements) {
    const plan = await suite.sql.unsafe(`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${statement.query}`, statement.parameters as Parameters<typeof suite.sql.unsafe>[1]);
    plans.push({ ...statement, plan });
  }
  expect(statements.filter((statement) => statement.page === 1)).toHaveLength(2);
  expect(statements.filter((statement) => statement.page === 2)).toHaveLength(2);
  await writeFile(join(tmpdir(), "enterprise-membership-list-plans.json"), `${JSON.stringify({ candidates: 126, matches: 26, httpRequests: 2, timings, plans }, null, 2)}\n`);
  return { first, second };
}

beforeEach(async () => {
  await suite.sql`truncate users cascade`;
});

describe("signed enterprise account pages", () => {
  it("returns a successful empty page with the default page size", async () => {
    const result = await call(suite.baseUrl, path);
    expect(result.status).toBe(200);
    expect(result.json).toEqual({ page: 1, pageSize: 25, accounts: [], hasMore: false });
  });

  it("reads beyond one hundred expired candidates and returns all 26 matches in two signed requests", async () => {
    await seed(126);
    await suite.sql`insert into enterprise_memberships(user_id,expires_at,entry_timezone,contract_number,team_studios,projects_per_studio,concurrent_editors,studio_members,project_members,storage_bytes,fallback_tier,revision)
      select id,'2000-01-01'::timestamptz,'UTC',id::text,8,500,30,200,80,1099511627776,'base',1 from users where id > ${id(26)}::uuid`;
    const { first, second } = await measuredPages();
    expect(first.status).toBe(200);
    expect(Object.keys(first.json).sort()).toEqual(["accounts", "hasMore", "page", "pageSize"]);
    expect(first.json).toMatchObject({ page: 1, pageSize: 25, hasMore: true });
    expect(first.json.accounts.map((account: { account: { id: string } }) => account.account.id)).toEqual(Array.from({ length: 25 }, (_, index) => id(26 - index)));
    expect(new Set(first.json.accounts.map((account: { reading: { asOf: string } }) => account.reading.asOf)).size).toBe(1);
    expect(second.status).toBe(200);
    expect(second.json).toMatchObject({ page: 2, pageSize: 25, hasMore: false });
    expect(second.json.accounts.map((account: { account: { id: string } }) => account.account.id)).toEqual([id(1)]);
    const keys = await getRedis().keys(`${env.ENV}:ratelimit:internal-api:*`);
    expect(keys).toHaveLength(1);
    expect(await getRedis().zcard(keys[0]!)).toBe(2);
  });

  it("uses the canonical profile for active, missing, expired and subscription-derived memberships", async () => {
    await seed(9);
    await agreement(1, "2099-01-01T00:00:00Z");
    await agreement(2, "2000-01-01T00:00:00Z");
    await agreement(3, "2099-01-01T00:00:00Z", true);
    await suite.sql`update users set deleted_at=now() where id=${id(4)}`;
    await suite.sql`update users set membership_tier='base' where id=${id(5)}`;
    await agreement(5, "2099-01-01T00:00:00Z");
    await agreement(6, "2000-01-01T00:00:00Z", false, "self_hosted");
    await agreement(7, "2000-01-01T00:00:00Z");
    await suite.sql`update users set membership_tier='pro' where id in (${id(8)},${id(9)})`;
    await suite.sql`insert into subscriptions(user_id,stripe_subscription_id,tier,status,current_period_end,period,deleted_at) values
      (${id(7)},'sub_page_pro','pro','active','2099-01-01','month',null),
      (${id(8)},'sub_page_enterprise','enterprise','active','2099-01-01','month',null),
      (${id(8)},'sub_page_lapsed','pro','active','2000-01-01','month',null),
      (${id(9)},'sub_page_deleted','enterprise','active','2099-01-01','month',now()),
      (${id(9)},'sub_page_lapsed_deleted','pro','active','2000-01-01','month',null)`;
    const result = await call(suite.baseUrl, path);
    expect(result.status).toBe(200);
    expect(result.json.accounts.map((account: { account: { id: string }; reading: { enterpriseState: string } }) => [account.account.id, account.reading.enterpriseState])).toEqual([
      [id(8), "ordinary"], [id(3), "missing"], [id(1), "active"],
    ]);
    for (const listed of result.json.accounts) {
      const profile = await call(suite.baseUrl, `/internal/v1/accounts/${listed.account.id}/enterprise-membership`);
      expect(profile.status).toBe(200);
      expect({ ...profile.json, reading: { ...profile.json.reading, asOf: listed.reading.asOf } }).toEqual(listed);
    }
  });

  it("preserves microsecond ordering across the internal candidate batch boundary", async () => {
    await seed(102);
    await suite.sql`update users set created_at='2026-01-01'::timestamptz + ((103-right(id::text,12)::int) * interval '1 microsecond')`;
    await suite.sql`insert into enterprise_memberships(user_id,expires_at,entry_timezone,contract_number,team_studios,projects_per_studio,concurrent_editors,studio_members,project_members,storage_bytes,fallback_tier,revision)
      select id,'2000-01-01'::timestamptz,'UTC',id::text,8,500,30,200,80,1099511627776,'base',1 from users where id < ${id(101)}::uuid`;
    const result = await call(suite.baseUrl, path);
    expect(result.status).toBe(200);
    expect(result.json.accounts.map((account: { account: { id: string } }) => account.account.id)).toEqual([id(101), id(102)]);
    expect(result.json.hasMore).toBe(false);
  });

  it("reads one membership snapshot while a committed tier change waits at the candidate scan", async () => {
    await seed(2);
    expect((await call(suite.baseUrl, path)).status).toBe(200);
    let unlock!: () => void;
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const released = new Promise<void>((resolve) => { unlock = resolve; });
    const holding = suite.sql.begin(async (tx) => {
      await tx`lock table users in access exclusive mode`;
      locked(); await released;
      await tx`update users set membership_tier='base' where id=${id(1)}`;
    });
    let pending: ReturnType<typeof call> | undefined;
    try {
      await ready;
      pending = call(suite.baseUrl, path);
      await waitUntilBlockedOn(suite.sql, ["users", "select"]);
      unlock(); await holding;
      const result = await pending;
      expect(result.status).toBe(200);
      expect(result.json.accounts.map((account: { account: { id: string } }) => account.account.id)).toEqual([id(2), id(1)]);
      const after = await call(suite.baseUrl, path);
      expect(after.json.accounts.map((account: { account: { id: string } }) => account.account.id)).toEqual([id(2)]);
    } finally {
      unlock(); await holding; await Promise.allSettled([pending]);
    }
  });

  it("retains access to pages above ten thousand", async () => {
    const result = await call(suite.baseUrl, `${path}?page=10001&pageSize=25`);
    expect(result.status).toBe(200);
    expect(result.json).toEqual({ page: 10001, pageSize: 25, accounts: [], hasMore: false });
  });

  it.each([
    "page=0", "page=-1", "page=1.5", "page=NaN", "page=9007199254740992", "page=360287970189640&pageSize=25",
    "pageSize=0", "pageSize=-1", "pageSize=1.5", "pageSize=101", "pageSize=Infinity", "page=1&extra=yes",
  ])("rejects an invalid paging query: %s", async (query) => {
    const result = await call(suite.baseUrl, `${path}?${query}`);
    expect(result.status).toBe(422);
  });

  it("retains signature and nonce enforcement on the list route", async () => {
    expect((await call(suite.baseUrl, path, { unsigned: true })).status).toBe(401);
    expect((await call(suite.baseUrl, path, { secret: "incorrect-secret" })).status).toBe(401);
    const valid = await call(suite.baseUrl, path);
    expect(valid.status).toBe(200);
    expect((await valid.replay()).status).toBe(401);
  });
});
