// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the product passes between the page and the billing service for prepaid membership (inner#2158 §8.6, §13,
 * §21 Q-quote-fallback, Q-upgrade-answer):
 *
 * - A plan change carries the page's return address to the billing service, which records it on the upgrade order
 *   and answers with its cashier page (PD-9).
 * - The credit pack list goes to the page as the billing service wrote it, tax flag included (PD-22).
 * - The membership panel passes on the tax flag and the upgrade quotes, and names how the stored membership is paid
 *   for; when the billing service cannot be read it keeps the last tax flag and offers no quote.
 */

import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({ fullStream: (async function* () {})(), text: Promise.resolve(""), usage: Promise.resolve({ totalTokens: 0 }) }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

import { insertAccount, loginCookie, useCommerceApp, type BillingRequest } from "./commerce-harness.js";

const suite = useCommerceApp("prepaid-membership-forwarding");

const DAY = 86_400_000;

/**
 * Send one request to the product as a signed-in account.
 * @param userId - The account.
 * @param method - The method.
 * @param path - The web path under `/api/v1`.
 * @param body - The JSON body, if any.
 * @param idempotencyKey - The key, if any.
 * @returns The response.
 */
async function send(userId: string, method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<Response> {
  const headers: Record<string, string> = { cookie: await loginCookie(userId) };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (idempotencyKey !== undefined) headers["idempotency-key"] = idempotencyKey;
  return suite.app.request(`/api/v1${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

const PRICES = {
  pro: { month: { priceCents: 4900, currency: "cny" }, year: { priceCents: 49000, currency: "cny" } },
  team: { month: { priceCents: 9900, currency: "cny" }, year: { priceCents: 99000, currency: "cny" } },
};

/**
 * A stored prepaid PRO term for an account.
 * @param userId - The account.
 * @param end - When the term ends.
 */
async function prepaidTerm(userId: string, end: Date): Promise<void> {
  await suite.sql`UPDATE users SET membership_tier = 'pro' WHERE id = ${userId}`;
  await suite.sql`INSERT INTO subscriptions(user_id,stripe_subscription_id,tier,period,status,current_period_end,cancel_at_period_end,plan_kind)
    VALUES (${userId},${`prepaid_${userId.replaceAll("-", "")}`},'pro','month','active',${end},false,'prepaid')`;
}

describe("the plan change carries the return address (PD-9)", () => {
  it("forwards return_url to the billing service and sends back its cashier page", async () => {
    const userId = await insertAccount(suite.sql);
    const key = `k-${randomUUID()}`;
    const cashier = "https://pay.example.test/pay/22222222-2222-4222-8222-222222222222";
    suite.reply = () => ({ status: 200, body: { url: cashier } });
    const body = { tier: "team", period: "month", return_url: "https://app.example.test/s/mine?membership=open" };

    const res = await send(userId, "POST", "/account/subscription/change", body, key);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: cashier });
    expect(suite.received).toEqual([
      { method: "POST", path: `/v1/users/${userId}/subscription/change?locale=en`, signer: "product", idempotencyKey: key, body: { ...body, checkoutSnapshot: expect.any(Object) } },
    ]);
  });
});

describe("the quote an auto-renewing purchase is confirmed on (inner#1058)", () => {
  const body = { tier: "team", period: "month", time_zone: "Asia/Singapore" };

  it("is asked of the billing service and sent back as it answered", async () => {
    const userId = await insertAccount(suite.sql);
    const quote = { data: { kind: "change", quotedAt: 1_800_000_000 } };
    suite.reply = () => ({ status: 200, body: quote });

    const res = await send(userId, "POST", "/account/subscription/quote", body);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(quote);
    expect(suite.received).toEqual([
      { method: "POST", path: `/v1/users/${userId}/subscription/quote?locale=en`, signer: "product", idempotencyKey: null, body },
    ]);
  });

  it("passes on the billing service's refusal", async () => {
    const userId = await insertAccount(suite.sql);
    const refusal = { error: { code: 409, message: "You are already on this plan." } };
    suite.reply = () => ({ status: 409, body: refusal });

    const res = await send(userId, "POST", "/account/subscription/quote", body);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(refusal);
  });

  it("refuses a request without a time zone before asking", async () => {
    const userId = await insertAccount(suite.sql);

    const res = await send(userId, "POST", "/account/subscription/quote", { tier: "team", period: "month" });

    expect(res.status).toBe(422);
    expect(suite.received).toEqual([]);
  });
});

describe("the credit pack list (PD-22)", () => {
  it("passes the tax flag to the page as the billing service wrote it", async () => {
    const userId = await insertAccount(suite.sql);
    const tiers = {
      data: { packs: [{ credits: 1000, priceCents: 8000, currency: "cny" }], confirmTimeoutMs: 15000, refundLines: ["r"], consentText: "c", taxIncluded: true },
    };
    suite.reply = () => ({ status: 200, body: tiers });

    const res = await send(userId, "GET", "/payment/tiers");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(tiers);
  });
});

describe("the membership panel for a prepaid term", () => {
  /**
   * The billing service's panel answer.
   * @param data - Fields over the prices.
   * @returns The reply.
   */
  function panel(data: Record<string, unknown>): (req: BillingRequest) => { status: number; body: unknown } {
    return (req) =>
      req.path.includes("/membership-panel")
        ? { status: 200, body: { data: { prices: PRICES, payableInvoiceUrl: null, ...data } } }
        : { status: 200, body: { data: { ok: true } } };
  }

  it("passes on the tax flag and the upgrade quotes, and names the plan kind of the stored term", async () => {
    const userId = await insertAccount(suite.sql);
    const end = new Date(Date.now() + 20 * DAY);
    end.setUTCMilliseconds(0);
    await prepaidTerm(userId, end);
    suite.reply = panel({ taxIncluded: true, upgradeQuotes: { team: { amountCents: 3333, currency: "cny" } } });

    const res = await send(userId, "GET", "/account/membership");

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      tier: "pro",
      taxIncluded: true,
      upgradeQuotes: { team: { amountCents: 3333, currency: "cny" } },
      subscription: { state: "active", tier: "pro", period: "month", currentPeriodEnd: end.toISOString(), cancelAtPeriodEnd: false, planKind: "prepaid" },
    });
  });

  it("names an ended prepaid term, its tier and its end, while the account reads as base", async () => {
    const userId = await insertAccount(suite.sql);
    const end = new Date(Date.now() - 2 * DAY);
    end.setUTCMilliseconds(0);
    await prepaidTerm(userId, end);
    suite.reply = panel({ taxIncluded: true, upgradeQuotes: null });

    const res = await send(userId, "GET", "/account/membership");

    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      tier: "base",
      subscription: { state: "none", tier: "pro", currentPeriodEnd: end.toISOString(), planKind: "prepaid" },
    });
  });

  it("keeps the last tax flag and offers no quote when the billing service cannot be read (Q-quote-fallback)", async () => {
    const userId = await insertAccount(suite.sql);
    await prepaidTerm(userId, new Date(Date.now() + 20 * DAY));
    suite.reply = panel({ taxIncluded: true, upgradeQuotes: { team: { amountCents: 3333, currency: "cny" } } });
    await send(userId, "GET", "/account/membership");
    suite.reply = () => ({ status: 503, body: { error: { code: 503 } } });

    const res = await send(userId, "GET", "/account/membership");

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({ taxIncluded: true, upgradeQuotes: null });
  });

  it("reads an auto-renewing deployment's answer, with neither field, as untaxed with no quotes", async () => {
    const userId = await insertAccount(suite.sql);
    suite.reply = panel({});

    const res = await send(userId, "GET", "/account/membership");

    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({ taxIncluded: false, upgradeQuotes: null });
  });
});
