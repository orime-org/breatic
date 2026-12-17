// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The product side of prepaid membership facts (inner#2158 §8.1, §8.5, §13, §14.3, §15.4), against the migrated
 * product database:
 *
 * - `subscriptions.plan_kind` exists, defaults to `auto_renewing` and takes only the two kinds; the reminder table
 *   `membership_expiry_reminders` holds one row per `(user_id, period_end)`; the bell accepts `membership.expiring`
 *   (CP-12).
 * - A fact from the previous billing service, without a plan kind, leaves an auto-renewing row as it was (CP-3); a
 *   prepaid fact stores `plan_kind = prepaid` (CP-4).
 * - The daily reconcile fact of a prepaid row whose term has ended settles the account to base with the existing
 *   settlement bell and, after the commit, its mail (MB-34).
 */

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { initCore, subscriptionFactRequestSchema, type SubscriptionFactRequest } from "@breatic/core";
import type * as SettleTier from "@server/modules/account/settle-tier.js";
import { applySubscriptionFact } from "@server/modules/commerce/commerce-subscription-facts.service.js";

const mail = vi.hoisted(() => vi.fn(async (_userId: string, _payload: unknown): Promise<void> => {}));
vi.mock("@server/modules/account/settle-tier.js", async (original) => ({
  ...(await original<typeof SettleTier>()),
  sendMembershipEndedMail: vi.fn(),
  sendSubscriptionSettledMail: mail,
}));

const DAY = 86_400_000;

let sql: ReturnType<typeof postgres>;

beforeAll(() => {
  initCore(process.env);
  sql = postgres(inject("DATABASE_URL"), { max: 4, prepare: false, connection: { application_name: "prepaid-membership-facts-test" } });
});
beforeEach(() => {
  vi.clearAllMocks();
});
afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

/**
 * One account on a stored tier.
 * @param tier - Its stored tier.
 * @returns Its id.
 */
async function account(tier = "base"): Promise<string> {
  const userId = randomUUID();
  await sql`INSERT INTO users(id,email,membership_tier,locale) VALUES (${userId},${`${userId}@example.test`},${tier},'zh-CN')`;
  return userId;
}

/**
 * The prepaid row id of an account: `prepaid_` and its id without hyphens (§8.1).
 * @param userId - The account.
 * @returns The id stored in `stripe_subscription_id`.
 */
function prepaidId(userId: string): string {
  return `prepaid_${userId.replaceAll("-", "")}`;
}

/**
 * A fact request, as the billing service sends it; a `planKind` rides in the untyped fact fields because the
 * current contract type does not know it yet.
 * @param userId - Whose.
 * @param fact - The fact fields to set over a PRO monthly active row.
 * @param referenceId - What its tier ledger row points at.
 * @returns The request.
 */
function request(userId: string, fact: Record<string, unknown>, referenceId = `payment:${randomUUID()}`): SubscriptionFactRequest {
  return {
    userId,
    fact: {
      stripeSubscriptionId: prepaidId(userId),
      tier: "pro",
      period: "month",
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 20 * DAY).toISOString(),
      cancelAtPeriodEnd: false,
      hasPendingUpdate: false,
      pendingTier: null,
      pendingPeriod: null,
      observedAt: new Date(Date.now() - 60_000).toISOString(),
      firstActiveAt: new Date(Date.now() - 60_000).toISOString(),
      ...fact,
    },
    notices: [],
    started: null,
    referenceId,
  };
}

describe("the product schema (CP-12)", () => {
  it("adds subscriptions.plan_kind, not null, defaulting to auto_renewing", async () => {
    expect(await sql`
      SELECT is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'subscriptions' AND column_name = 'plan_kind'`).toEqual([
      { is_nullable: "NO", column_default: expect.stringContaining("auto_renewing") },
    ]);
  });

  it("reads a row written without a plan kind as auto_renewing and refuses an unknown kind", async () => {
    const userId = await account();
    const sub = `sub_${randomUUID()}`;
    await sql`INSERT INTO subscriptions(user_id,stripe_subscription_id,tier,period,status,current_period_end,cancel_at_period_end)
      VALUES (${userId},${sub},'pro','month','active','2099-01-01',false)`;
    expect(await sql`SELECT plan_kind FROM subscriptions WHERE stripe_subscription_id = ${sub}`).toEqual([{ plan_kind: "auto_renewing" }]);
    await expect(sql`UPDATE subscriptions SET plan_kind = 'other' WHERE stripe_subscription_id = ${sub}`).rejects.toMatchObject({ code: "23514" });
  });

  it("creates membership_expiry_reminders with user_id, period_end and created_at", async () => {
    const columns = await sql<{ column_name: string; data_type: string; is_nullable: string }[]>`
      SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'membership_expiry_reminders'`;
    const byName = Object.fromEntries(columns.map((c) => [c.column_name, { type: c.data_type, nullable: c.is_nullable }]));
    expect(byName).toMatchObject({
      user_id: { type: "uuid", nullable: "NO" },
      period_end: { type: "timestamp with time zone", nullable: "NO" },
      created_at: { type: "timestamp with time zone", nullable: "NO" },
    });
  });

  it("holds one reminder per (user_id, period_end)", async () => {
    const userId = await account();
    const end = "2027-02-10T00:00:00.000Z";
    const other = "2027-03-10T00:00:00.000Z";
    await sql`INSERT INTO membership_expiry_reminders(user_id, period_end) VALUES (${userId}, ${end})`;
    await expect(sql`INSERT INTO membership_expiry_reminders(user_id, period_end) VALUES (${userId}, ${end})`).rejects.toMatchObject({ code: "23505" });
    await sql`INSERT INTO membership_expiry_reminders(user_id, period_end) VALUES (${userId}, ${other})`;
    expect(await sql`SELECT period_end FROM membership_expiry_reminders WHERE user_id = ${userId} ORDER BY period_end`).toEqual([
      { period_end: new Date(end) },
      { period_end: new Date(other) },
    ]);
  });

  it("lets the bell hold membership.expiring", async () => {
    const userId = await account();
    expect(await sql`INSERT INTO notifications(user_id,type,payload) VALUES (${userId},'membership.expiring','{}'::jsonb) RETURNING type`).toEqual([
      { type: "membership.expiring" },
    ]);
  });
});

describe("plan kinds through the fact receiver (CP-3, CP-4)", () => {
  it("leaves an auto-renewing row auto_renewing when the previous billing service sends a fact without a plan kind", async () => {
    const userId = await account();
    const sub = `sub_${randomUUID()}`;
    const first = subscriptionFactRequestSchema.parse(request(userId, { stripeSubscriptionId: sub, observedAt: "2026-11-20T10:00:00.000Z" }, "evt_1"));
    await applySubscriptionFact(randomUUID(), first);
    const next = subscriptionFactRequestSchema.parse(request(userId, { stripeSubscriptionId: sub, observedAt: "2026-11-20T11:00:00.000Z", tier: "team" }, "evt_2"));

    expect(await applySubscriptionFact(randomUUID(), next)).toEqual({ httpStatus: 200, body: { tier: "team", endedFrom: null } });
    expect(await sql`SELECT plan_kind, tier, status FROM subscriptions WHERE stripe_subscription_id = ${sub}`).toEqual([
      { plan_kind: "auto_renewing", tier: "team", status: "active" },
    ]);
  });

  it("stores plan_kind = prepaid from a prepaid fact, with the rest of the row as the fact says", async () => {
    const userId = await account();
    const end = new Date(Date.now() + 20 * DAY);
    end.setUTCMilliseconds(0);

    const answer = await applySubscriptionFact(randomUUID(), request(userId, { planKind: "prepaid", currentPeriodEnd: end.toISOString() }));

    expect(answer).toEqual({ httpStatus: 200, body: { tier: "pro", endedFrom: null } });
    expect(await sql`
      SELECT plan_kind, tier, period, status, current_period_end, cancel_at_period_end, has_pending_update
      FROM subscriptions WHERE stripe_subscription_id = ${prepaidId(userId)}`).toEqual([
      { plan_kind: "prepaid", tier: "pro", period: "month", status: "active", current_period_end: end, cancel_at_period_end: false, has_pending_update: false },
    ]);
    expect(await sql`SELECT membership_tier FROM users WHERE id = ${userId}`).toEqual([{ membership_tier: "pro" }]);
  });
});

describe("the reconcile fact after a prepaid term ended (MB-34)", () => {
  it("settles the account to base with the settlement bell, and mails it after the commit", async () => {
    const userId = await account();
    // The term was bought and is stored, then ran out yesterday.
    await applySubscriptionFact(randomUUID(), request(userId, { planKind: "prepaid", observedAt: new Date(Date.now() - 40 * DAY).toISOString() }));
    expect(await sql`SELECT membership_tier FROM users WHERE id = ${userId}`).toEqual([{ membership_tier: "pro" }]);
    mail.mockImplementationOnce(async (_userId, payload) => {
      // Sent after the commit: the bell it repeats is already readable from another connection.
      const rows = await sql<{ payload: unknown }[]>`SELECT payload FROM notifications WHERE user_id = ${userId} AND type = 'membership.subscription_settled'`;
      expect(rows.map((row) => row.payload)).toEqual([payload]);
    });

    const ended = request(
      userId,
      { planKind: "prepaid", currentPeriodEnd: new Date(Date.now() - DAY).toISOString(), observedAt: new Date(Date.now() - DAY + 1000).toISOString() },
      `reconcile:${prepaidId(userId)}`,
    );
    const answer = await applySubscriptionFact(randomUUID(), ended);

    expect(answer).toEqual({ httpStatus: 200, body: { tier: "base", endedFrom: "pro" } });
    expect(await sql`SELECT membership_tier FROM users WHERE id = ${userId}`).toEqual([{ membership_tier: "base" }]);
    const bell = await sql<{ payload: Record<string, unknown> }[]>`
      SELECT payload FROM notifications WHERE user_id = ${userId} AND type = 'membership.subscription_settled'`;
    expect(bell).toHaveLength(1);
    expect(bell[0]!.payload).toMatchObject({ fromStoredTier: "pro", toStoredTier: "base", effectiveTier: "base", survivingSources: [] });
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail).toHaveBeenCalledWith(userId, bell[0]!.payload);
  });
});
