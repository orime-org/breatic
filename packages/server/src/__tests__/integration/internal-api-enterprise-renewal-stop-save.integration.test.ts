// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Converting a Pro or Team account to enterprise opens a task to stop its
 * self-service renewal (inner#2537 acceptance 1, 2, 3, 5; design §5.1-§5.4).
 *
 * The enterprise save (`POST /internal/v1/accounts/:userId/enterprise-membership`)
 * writes, in its own transaction, one `enterprise_renewal_stops` row
 * (`pending`, round 1, a deadline `renewal_stop_receipt_deadline_minutes`
 * after the conversion) and one `commerce_outbox` row of type
 * `enterprise_renewal_stop` under `renewal-stop:<conversionKey>`, but only for
 * an applied conversion from `pro` or `team` on a deployment that sells.
 * Refusals, edits of an existing agreement, conversions from any other tier,
 * deployments that sell nothing and replays open nothing. An unreachable
 * billing service never blocks the conversion, and the row delivered later
 * carries the original conversion key and round. `GET
 * /internal/v1/enterprise-membership-operations/:key` carries the task as an
 * optional `renewalStop` beside the stored result.
 *
 * Real PostgreSQL and Redis; the internal app on a loopback socket; a
 * stand-in billing inbox that checks the product's signature.
 */

import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { createInternalAuth, enterpriseMembershipOperationReadSchema, env, getRedis, initCore } from "@breatic/core";
import { forwardNextCommerceEvent } from "@server/modules/commerce/commerce-relay.js";
import { COMMERCE_SECRET, PREVIOUS_SECRET, SECRET, call, serveOnLoopback, useInternalApp, type RunningApp } from "./internal-api-harness.js";

const suite = useInternalApp("internal-api-enterprise-renewal-stop-save");

const UNREACHABLE = "http://127.0.0.1:9";
const limits = { team_studios: 8, projects_per_studio: 500, concurrent_editors: 30, studio_members: 200, project_members: 80, storage_bytes: 1099511627776 };
const body = { targetTier: "enterprise", expiresAt: "2099-10-26T00:00:00.000Z", entryTimezone: "UTC", contractNumber: "ENT-2537", limits, expectedRevision: null, expectedStoredTier: "pro" };

/**
 * Core with the internal API on, selling through a billing service at `billingUrl`, or selling nothing.
 * @param billingUrl - The billing service's address; empty sells nothing.
 */
function initDeployment(billingUrl: string): void {
  initCore({
    ...process.env,
    CHARGING_ENABLED: "true",
    INTERNAL_API_ENABLED: "true",
    INTERNAL_API_SECRET: SECRET,
    INTERNAL_API_SECRET_PREVIOUS: PREVIOUS_SECRET,
    COMMERCE_API_SECRET: COMMERCE_SECRET,
    COMMERCE_API_URL: billingUrl,
    EMAIL_BACKEND: "disabled",
  });
}

beforeEach(() => {
  initDeployment(UNREACHABLE);
});

/**
 * One live account on a tier.
 * @param tier - Its stored membership tier.
 * @returns Its id.
 */
async function account(tier: string): Promise<string> {
  const [row] = await suite.sql<{ id: string }[]>`insert into users (email,membership_tier) values (${`${randomUUID()}@example.test`},${tier}) returning id`;
  return row!.id;
}

/**
 * A back-office operation key.
 * @returns A fresh `bo-<uuid>`.
 */
function key(): string {
  return `bo-${randomUUID()}`;
}

/**
 * The membership write path for one account.
 * @param id - The account.
 * @returns The path.
 */
function path(id: string): string {
  return `/internal/v1/accounts/${id}/enterprise-membership`;
}

/**
 * Save an enterprise agreement for an account.
 * @param id - The account.
 * @param requestKey - The operation key.
 * @param over - Body fields to change.
 * @returns What came back.
 */
function save(id: string, requestKey: string, over: Record<string, unknown> = {}): ReturnType<typeof call> {
  return call(suite.baseUrl, path(id), { body: { ...body, ...over }, idempotencyKey: requestKey });
}

/** One stop task as stored. */
interface StopRow {
  conversion_key: string;
  user_id: string;
  converted_at: Date;
  attempt: number;
  status: string;
  reason: string | null;
  deadline_at: Date;
  receipt: unknown;
  receipt_at: Date | null;
  alert_opened_at: Date | null;
  alert_mailed_at: Date | null;
  alert_last_error: string | null;
  deadline_seconds: number;
}

/**
 * The stop tasks opened under one conversion key.
 * @param conversionKey - The operation key.
 * @returns Its rows.
 */
async function stops(conversionKey: string): Promise<StopRow[]> {
  return suite.sql<StopRow[]>`
    select conversion_key,user_id,converted_at,attempt,status,reason,deadline_at,receipt,receipt_at,alert_opened_at,alert_mailed_at,alert_last_error,
      extract(epoch from deadline_at - converted_at)::float8 as deadline_seconds
    from enterprise_renewal_stops where conversion_key=${conversionKey} and deleted_at is null`;
}

/**
 * The outbox rows of one conversion's stop aggregate, oldest first.
 * @param conversionKey - The operation key.
 * @returns Type and payload of each.
 */
async function outbox(conversionKey: string): Promise<Array<{ type: string; payload: Record<string, unknown> }>> {
  return suite.sql<{ type: string; payload: Record<string, unknown> }[]>`
    select type,payload from commerce_outbox where aggregate_key=${`renewal-stop:${conversionKey}`} order by seq`;
}

/**
 * Every stop outbox row any account has, for the cases that must open none.
 * @param userId - The account.
 * @returns How many tasks and stop events name it.
 */
async function everythingFor(userId: string): Promise<{ tasks: number; events: number }> {
  const [tasks] = await suite.sql<{ n: number }[]>`select count(*)::int n from enterprise_renewal_stops where user_id=${userId}`;
  const [events] = await suite.sql<{ n: number }[]>`select count(*)::int n from commerce_outbox where type='enterprise_renewal_stop' and payload->>'userId'=${userId}`;
  return { tasks: tasks!.n, events: events!.n };
}

/**
 * Read one operation over the back office's read endpoint.
 * @param requestKey - The operation key.
 * @returns What came back.
 */
function operation(requestKey: string): ReturnType<typeof call> {
  return call(suite.baseUrl, `/internal/v1/enterprise-membership-operations/${requestKey}`);
}

describe("a conversion opens one renewal stop (acceptance 1)", () => {
  it.each(["pro", "team"])("opens a pending round-1 task and its outbox event with the conversion for a %s account", async (tier) => {
    const id = await account(tier);
    const k = key();
    const saved = await save(id, k, { expectedStoredTier: tier });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ status: "applied", before: { storedTier: tier }, after: { storedTier: "enterprise" } });
    expect(await suite.sql`select membership_tier from users where id=${id}`).toEqual([{ membership_tier: "enterprise" }]);

    const rows = await stops(k);
    expect(rows).toHaveLength(1);
    const stop = rows[0]!;
    expect(stop).toMatchObject({
      conversion_key: k, user_id: id, attempt: 1, status: "pending", reason: null, receipt: null, receipt_at: null,
      alert_opened_at: null, alert_mailed_at: null, alert_last_error: null,
    });
    // renewal_stop_receipt_deadline_minutes defaults to 30 (design §5.6).
    expect(stop.deadline_seconds).toBeGreaterThanOrEqual(1799);
    expect(stop.deadline_seconds).toBeLessThanOrEqual(1801);

    expect(await outbox(k)).toEqual([
      { type: "enterprise_renewal_stop", payload: { conversionKey: k, userId: id, convertedAt: stop.converted_at.toISOString(), attempt: 1 } },
    ]);
  });

  it("takes effect while the billing service is unreachable, keeps the event and later delivers the original conversion key and round (acceptance 3)", async () => {
    // Rows other cases left would be taken before this case's own.
    await suite.sql`delete from commerce_outbox`;
    const id = await account("pro");
    const k = key();
    const saved = await save(id, k);
    expect(saved.status).toBe(200);
    expect(saved.json.status).toBe("applied");
    expect(await suite.sql`select membership_tier from users where id=${id}`).toEqual([{ membership_tier: "enterprise" }]);

    const down = await forwardNextCommerceEvent();
    expect(down).toMatchObject({ error: expect.anything() });
    const [kept] = await suite.sql<{ id: string; seq: string; sent: boolean; attempts: number }[]>`
      select id, seq::text as seq, sent_at is not null as sent, attempts from commerce_outbox where aggregate_key=${`renewal-stop:${k}`}`;
    expect(kept).toMatchObject({ sent: false, attempts: 1 });

    const seen: Array<{ path: string; signer: string; body: unknown }> = [];
    const billing = new Hono();
    billing.use("*", createInternalAuth({
      secretsFor: (signer) => (signer === "product" ? { current: COMMERCE_SECRET, previous: "" } : null),
      mayAccess: () => true,
      redis: getRedis,
      keyPrefix: () => `${env.ENV}:renewal-stop-inbox`,
      report: () => undefined,
    })());
    billing.post("/v1/inbox/:outboxId", async (c) => {
      seen.push({ path: c.req.path, signer: c.req.header("x-internal-admin") ?? "", body: await c.req.json() });
      return c.json({ result: "applied" });
    });
    const running: RunningApp = await serveOnLoopback(billing);
    try {
      // The billing service is back; the product restarted pointing at it.
      initDeployment(running.baseUrl);
      await suite.sql`update commerce_outbox set next_attempt_at=now() where id=${kept!.id}`;
      expect(await forwardNextCommerceEvent()).toEqual({ id: kept!.id });
    } finally {
      await running.close();
    }
    const [stop] = await stops(k);
    expect(seen).toEqual([{
      path: `/v1/inbox/${kept!.id}`,
      signer: "product",
      body: { type: "enterprise_renewal_stop", aggregateKey: `renewal-stop:${k}`, seq: Number(kept!.seq), payload: { conversionKey: k, userId: id, convertedAt: stop!.converted_at.toISOString(), attempt: 1 } },
    }]);
    // The inbox taking the event is not the renewal being stopped.
    expect(stop).toMatchObject({ status: "pending", attempt: 1, receipt: null });
    expect(await suite.sql`select membership_tier from users where id=${id}`).toEqual([{ membership_tier: "enterprise" }]);
  });
});

describe("nothing else opens a renewal stop (acceptance 2)", () => {
  it("opens nothing when the agreement saved is already over, so the Pro subscription the account still uses keeps renewing", async () => {
    const id = await account("pro");
    const k = key();
    const saved = await save(id, k, { expiresAt: "2020-01-01T00:00:00.000Z" });
    expect(saved.json.status).toBe("applied");
    expect(await stops(k)).toEqual([]);
    expect(await outbox(k)).toEqual([]);
  });

  it("opens a task when an expired agreement is renewed while the account is on Pro through a live subscription", async () => {
    const id = await account("pro");
    await save(id, key());
    await suite.sql`update enterprise_memberships set expires_at = now() - interval '1 day' where user_id = ${id}`;
    await suite.sql`insert into subscriptions(user_id, stripe_subscription_id, tier, period, status, current_period_end, cancel_at_period_end)
      values (${id}, ${`sub_${randomUUID()}`}, 'pro', 'month', 'active', now() + interval '20 days', false)`;
    const renewal = key();
    const saved = await save(id, renewal, { expectedStoredTier: "enterprise", expectedRevision: 1 });
    expect(saved.json.status).toBe("applied");
    expect(await stops(renewal)).toEqual([expect.objectContaining({ user_id: id, attempt: 1, status: "pending" })]);
  });

  it("opens nothing for a refused save", async () => {
    const id = await account("pro");
    const stale = key();
    const refused = await save(id, stale, { expectedStoredTier: "team" });
    expect(refused.status).toBe(200);
    expect(refused.json).toMatchObject({ status: "refused", code: "revision_conflict" });
    expect(await stops(stale)).toEqual([]);
    expect(await outbox(stale)).toEqual([]);

    const nobody = key();
    const missing = await save(randomUUID(), nobody);
    expect(missing.json).toMatchObject({ status: "refused", code: "account_not_found" });
    expect(await stops(nobody)).toEqual([]);
    expect(await outbox(nobody)).toEqual([]);
    expect(await everythingFor(id)).toEqual({ tasks: 0, events: 0 });
  });

  it("opens nothing when an existing enterprise agreement is edited", async () => {
    const id = await account("pro");
    const first = key();
    expect((await save(id, first)).json.status).toBe("applied");
    const before = await stops(first);
    expect(before).toHaveLength(1);

    const edit = key();
    const edited = await save(id, edit, { expectedStoredTier: "enterprise", expectedRevision: 1, contractNumber: "ENT-2537-EDIT" });
    expect(edited.json).toMatchObject({ status: "applied", before: { storedTier: "enterprise" } });
    expect(await stops(edit)).toEqual([]);
    expect(await outbox(edit)).toEqual([]);
    expect(await stops(first)).toEqual(before);
    expect(await outbox(first)).toHaveLength(1);
    expect(await everythingFor(id)).toEqual({ tasks: 1, events: 1 });
  });

  it("opens nothing when a legacy enterprise account gets its first agreement", async () => {
    const id = await account("enterprise");
    const k = key();
    expect((await save(id, k, { expectedStoredTier: "enterprise" })).json.status).toBe("applied");
    expect(await everythingFor(id)).toEqual({ tasks: 0, events: 0 });
  });

  it.each(["base", "self_hosted"])("opens nothing for an applied conversion from %s", async (tier) => {
    const id = await account(tier);
    const k = key();
    expect((await save(id, k, { expectedStoredTier: tier })).json).toMatchObject({ status: "applied", before: { storedTier: tier } });
    expect(await stops(k)).toEqual([]);
    expect(await outbox(k)).toEqual([]);
  });

  it("opens nothing while the deployment sells nothing", async () => {
    initDeployment("");
    const id = await account("pro");
    const k = key();
    expect((await save(id, k)).json.status).toBe("applied");
    expect(await stops(k)).toEqual([]);
    expect(await outbox(k)).toEqual([]);
  });

  it("returns the original result on a replay and opens nothing more, whatever the deployment now sells", async () => {
    const id = await account("team");
    const k = key();
    const first = await save(id, k, { expectedStoredTier: "team" });
    const opened = await stops(k);
    expect(opened).toHaveLength(1);
    const again = await save(id, k, { expectedStoredTier: "team" });
    expect(again.status).toBe(200);
    expect(again.json).toEqual(first.json);
    initDeployment("");
    const quiet = await save(id, k, { expectedStoredTier: "team" });
    expect(quiet.json).toEqual(first.json);
    expect(await stops(k)).toEqual(opened);
    expect(await outbox(k)).toHaveLength(1);
  });

  it("holds: a task exists exactly for an applied conversion from pro or team while selling, one per conversion", async () => {
    const tiers = ["base", "pro", "team", "self_hosted", "enterprise"] as const;
    const step = fc.record({ selling: fc.boolean(), kind: fc.constantFrom("apply", "stale", "replay") });
    await fc.assert(fc.asyncProperty(fc.constantFrom(...tiers), fc.array(step, { minLength: 1, maxLength: 4 }), async (start, steps) => {
      const id = await account(start);
      let storedTier: string = start;
      let revision: number | null = null;
      let expected = 0;
      let last: { key: string; over: Record<string, unknown>; json: unknown } | null = null;
      for (const s of steps) {
        initDeployment(s.selling ? UNREACHABLE : "");
        if (s.kind === "replay" && last !== null) {
          const replay = await save(id, last.key, last.over);
          expect(replay.json).toEqual(last.json);
          continue;
        }
        const k = key();
        const stale = s.kind === "stale";
        const over = { expectedStoredTier: stale ? (storedTier === "pro" ? "team" : "pro") : storedTier, expectedRevision: revision };
        const answer = await save(id, k, over);
        expect(answer.status).toBe(200);
        const applied = answer.json.status === "applied";
        expect(applied).toBe(!stale);
        const converts = applied && s.selling && (storedTier === "pro" || storedTier === "team");
        if (converts) expected += 1;
        expect(await stops(k)).toHaveLength(converts ? 1 : 0);
        expect(await outbox(k)).toHaveLength(converts ? 1 : 0);
        if (applied) {
          storedTier = "enterprise";
          revision = answer.json.after.enterprise.revision;
        }
        last = { key: k, over, json: answer.json };
      }
      expect(await everythingFor(id)).toEqual({ tasks: expected, events: expected });
    }), { numRuns: 12 });
  });
});

describe("the operation read carries the stop (acceptance 5)", () => {
  it("shows a pending task with its deadline beside the unchanged stored result", async () => {
    const id = await account("pro");
    const k = key();
    const saved = await save(id, k);
    const [stop] = await stops(k);
    const read = await operation(k);
    expect(read.status).toBe(200);
    // The back office parses the read with the contract's schema.
    expect(enterpriseMembershipOperationReadSchema.parse(read.json)).toEqual(read.json);
    const { renewalStop, ...result } = read.json;
    expect(result).toEqual(saved.json);
    expect(renewalStop).toMatchObject({
      version: 1, status: "pending", reason: null, attempt: 1, receipt: null, retryable: false,
      convertedAt: stop!.converted_at.toISOString(), deadlineAt: stop!.deadline_at.toISOString(),
    });
    expect([null, { openedAt: null, mailedAt: null, lastError: null }]).toContainEqual(renewalStop.alert);
  });

  it("leaves the field out for an operation that opened no task", async () => {
    const reads: string[] = [];
    const refusedKey = key();
    await save(await account("pro"), refusedKey, { expectedStoredTier: "team" });
    reads.push(refusedKey);
    const baseKey = key();
    await save(await account("base"), baseKey, { expectedStoredTier: "base" });
    reads.push(baseKey);
    const editedId = await account("pro");
    await save(editedId, key());
    const editKey = key();
    await save(editedId, editKey, { expectedStoredTier: "enterprise", expectedRevision: 1 });
    reads.push(editKey);
    initDeployment("");
    const quietKey = key();
    await save(await account("pro"), quietKey);
    reads.push(quietKey);
    for (const k of reads) {
      const read = await operation(k);
      expect(read.status).toBe(200);
      expect(read.json).not.toHaveProperty("renewalStop");
      expect(enterpriseMembershipOperationReadSchema.parse(read.json)).toEqual(read.json);
    }
  });
});
