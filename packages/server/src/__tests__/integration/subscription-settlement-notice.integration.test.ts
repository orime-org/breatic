// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { db, initCore, type SubscriptionFactRequest } from "@breatic/core";
import type * as SettleTier from "@server/modules/account/settle-tier.js";
import { applySubscriptionFact } from "@server/modules/commerce/commerce-subscription-facts.service.js";
import { applySubscriptionWrite } from "@server/modules/account/apply-subscription.js";

const mail = vi.hoisted(() => vi.fn(async (_userId: string, _payload: unknown): Promise<void> => {}));
vi.mock("@server/modules/account/settle-tier.js", async (original) => ({
  ...(await original<typeof SettleTier>()),
  sendMembershipEndedMail: vi.fn(),
  sendSubscriptionSettledMail: mail,
}));

let sql: ReturnType<typeof postgres>;

/** One live account whose stored ordinary tier is known. */
async function account(tier = "pro"): Promise<string> {
  const userId = randomUUID();
  await sql`insert into users(id,email,membership_tier,locale) values(${userId},${`${userId}@example.test`},${tier},'zh-CN')`;
  return userId;
}

/** A cancellation or first-invoice fact accepted by the existing commerce contract. */
function fact(userId: string, status: SubscriptionFactRequest["fact"]["status"] = "canceled", tier: "pro" | "team" = "pro"): SubscriptionFactRequest {
  return {
    userId,
    fact: { stripeSubscriptionId: `sub_${randomUUID()}`, tier, period: "month", status,
      currentPeriodEnd: status === "incomplete" ? null : "2099-01-01T00:00:00.000Z",
      cancelAtPeriodEnd: false, hasPendingUpdate: false, pendingTier: null, pendingPeriod: null,
      observedAt: "2026-11-30T04:00:00.000Z", firstActiveAt: null },
    notices: [], started: null, referenceId: "evt_subscription_settlement",
  };
}

/** Add one manual fact; ended facts intentionally remain stored. */
async function grant(userId: string, tier: "pro" | "team", expiresAt = "2099-01-01T00:00:00.000Z", revoked = false): Promise<void> {
  await sql`insert into ordinary_membership_grants(user_id,tier,expires_at,entry_timezone,revision,granted_at,revoked_at,last_operation_key)
    values(${userId},${tier},${expiresAt},'UTC',1,now(),${revoked ? "2026-01-01T00:00:00.000Z" : null},${`bo-${randomUUID()}`})`;
}

/** Read the new factual event without conflating historical membership-ended rows. */
async function notices(userId: string): Promise<Array<{ payload: Record<string, unknown> }>> {
  return sql`select payload from notifications where user_id=${userId} and type='membership.subscription_settled'`;
}

beforeAll(() => {
  initCore(process.env);
  sql = postgres(inject("DATABASE_URL"), { max: 4 });
});
beforeEach(() => vi.clearAllMocks());
afterAll(async () => { await sql?.end({ timeout: 1 }); });

describe("subscription settlement snapshot in the product transaction", () => {
  it.each([
    { stored: "pro", manual: "team" as const, effective: "team" },
    { stored: "team", manual: "pro" as const, effective: "pro" },
  ])("keeps effective $effective after stored $stored settles to base", async ({ stored, manual, effective }) => {
    const userId = await account(stored);
    await grant(userId, manual);
    const answer = await applySubscriptionFact(randomUUID(), fact(userId));
    expect(answer).toEqual({ httpStatus: 200, body: { tier: "base", endedFrom: stored } });
    const rows = await notices(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ version: 1, fromStoredTier: stored, toStoredTier: "base", subscriptionSituation: "none", effectiveTier: effective,
      survivingSources: [{ kind: "manual", tier: manual, expiresAt: "2099-01-01T00:00:00.000Z" }] });
    expect(mail).toHaveBeenCalledWith(userId, rows[0]!.payload);
    expect(await sql`select id from notifications where user_id=${userId} and type='membership.ended'`).toHaveLength(0);
  });

  it.each(["pro", "team"])("records a first unpaid invoice for legacy stored %s without inventing an ended subscription", async (tier) => {
    const userId = await account(tier);
    await applySubscriptionFact(randomUUID(), fact(userId, "incomplete"));
    const rows = await notices(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ fromStoredTier: tier, subscriptionSituation: "firstPaymentUnsettled", effectiveTier: "base", survivingSources: [] });
  });

  it.each(["expired", "revoked"])("keeps the %s manual tombstone while reporting the actual base entitlement", async (kind) => {
    const userId = await account();
    await grant(userId, "team", kind === "expired" ? "2000-01-01T00:00:00.000Z" : "2099-01-01T00:00:00.000Z", kind === "revoked");
    await applySubscriptionFact(randomUUID(), fact(userId));
    expect((await notices(userId))[0]?.payload).toMatchObject({ effectiveTier: "base", survivingSources: [] });
    expect(await sql`select user_id from ordinary_membership_grants where user_id=${userId}`).toHaveLength(1);
  });

  it("uses unexpected for a subscription state the product did not create", async () => {
    const userId = await account();
    await applySubscriptionFact(randomUUID(), fact(userId, "paused"));
    expect((await notices(userId))[0]?.payload).toMatchObject({ subscriptionSituation: "unexpected", effectiveTier: "base", survivingSources: [] });
  });

  it("keeps another active paid Team subscription outside the original notice gate", async () => {
    const userId = await account("pro");
    await grant(userId, "pro");
    await sql`insert into subscriptions(user_id,stripe_subscription_id,tier,period,status,current_period_end,cancel_at_period_end)
      values(${userId},${`sub_${randomUUID()}`},'team','month','active','2099-01-01',false)`;
    expect(await applySubscriptionFact(randomUUID(), fact(userId))).toEqual({ httpStatus: 200, body: { tier: "team", endedFrom: null } });
    expect(await notices(userId)).toHaveLength(0);
    expect(mail).not.toHaveBeenCalled();
  });

  it.each(["enterprise", "self_hosted"])("keeps protected %s outside the original notice gate", async (tier) => {
    const userId = await account(tier);
    await applySubscriptionFact(randomUUID(), fact(userId));
    expect(await notices(userId)).toHaveLength(0);
    expect(mail).not.toHaveBeenCalled();
    expect(await sql`select membership_tier from users where id=${userId}`).toEqual([{ membership_tier: tier }]);
  });

  it("mails only after commit and replays the original strict commerce answer once", async () => {
    const userId = await account();
    await grant(userId, "team");
    const delivery = randomUUID();
    const request = fact(userId);
    mail.mockImplementationOnce(async (_accountId, payload) => {
      expect((await notices(userId))[0]?.payload).toEqual(payload);
      await sql`update ordinary_membership_grants set revoked_at=now(),revision=2 where user_id=${userId}`;
    });
    const first = await applySubscriptionFact(delivery, request);
    const second = await applySubscriptionFact(delivery, request);
    expect(first).toEqual({ httpStatus: 200, body: { tier: "base", endedFrom: "pro" } });
    expect(second).toEqual(first);
    expect(mail).toHaveBeenCalledTimes(1);
    const rows = await notices(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload.effectiveTier).toBe("team");
    expect(rows[0]?.payload.survivingSources).toEqual([{ kind: "manual", tier: "team", expiresAt: "2099-01-01T00:00:00.000Z" }]);
  });

  it("rolls the bell back with the subscription and raw tier", async () => {
    const userId = await account();
    const request = fact(userId);
    await expect(db.transaction(async (tx) => {
      await applySubscriptionWrite({ userId, write: { ...request.fact, userId, currentPeriodEnd: new Date("2099-01-01"), observedAt: new Date(request.fact.observedAt), stripeItemId: null, payableInvoiceUrl: null }, referenceId: request.referenceId, firstActiveAt: null, tx });
      throw new Error("Caller transaction refused");
    })).rejects.toThrow("Caller transaction refused");
    expect(await notices(userId)).toHaveLength(0);
    expect(await sql`select membership_tier from users where id=${userId}`).toEqual([{ membership_tier: "pro" }]);
    expect(await sql`select id from subscriptions where user_id=${userId}`).toHaveLength(0);
    expect(mail).not.toHaveBeenCalled();
  });

  it("allows the new informational type while retaining the historical membership type", async () => {
    const userId = await account();
    const current = await sql`insert into notifications(user_id,type,payload) values(${userId},'membership.subscription_settled','{}'::jsonb) returning type`;
    expect(current).toEqual([{ type: "membership.subscription_settled" }]);
    expect(await sql`insert into notifications(user_id,type,payload) values(${userId},'membership.ended','{"fromTier":"pro"}'::jsonb) returning type`).toEqual([{ type: "membership.ended" }]);
    await expect(sql`insert into notifications(user_id,type,payload) values(${userId},'membership.invalid','{}'::jsonb)`).rejects.toMatchObject({ code: "23514" });
  });
});
