// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The prepaid consent and the reversed outcome as the product passes them between the page and the billing service
 * (inner#2158 §9, §13, §21 Q-consent-control, Q-membership-confirm):
 *
 * - A prepaid renewal checkout or upgrade change that carries `consented: true` reaches the billing service with it,
 *   alongside the same checkout snapshot a credit pack's checkout carries, under the request's locale; the billing
 *   service stamps the instant and the text versions from those, as it does for a credit pack (CP-C3).
 * - Without it, no consent is forwarded (CP-C3).
 * - The confirm answer for an order that was sent back keeps `outcome: "reversed"` and no conversion (CP-C4).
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

import { insertAccount, loginCookie, useCommerceApp } from "./commerce-harness.js";

const suite = useCommerceApp("prepaid-membership-consent");

const CASHIER = "https://pay.example.test/pay/22222222-2222-4222-8222-222222222222";
const RETURN_URL = "https://app.example.test/s/mine?membership=open";
/** The snapshot the credit pack's checkout forwards, for an account with no consent report and no ad click. */
const SNAPSHOT = { consent: expect.any(Object) as unknown, click: null, influencer: "official" };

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

describe("a prepaid renewal checkout (CP-C3)", () => {
  it("forwards consented: true with the credit pack's checkout snapshot", async () => {
    const userId = await insertAccount(suite.sql);
    const key = `k-${randomUUID()}`;
    suite.reply = () => ({ status: 200, body: { data: { url: CASHIER } } });
    const body = { tier: "pro", period: "year", return_url: RETURN_URL, consented: true };

    const res = await send(userId, "POST", "/account/subscription/checkout", body, key);

    expect(res.status).toBe(200);
    expect(suite.received).toEqual([
      expect.objectContaining({
        method: "POST",
        path: `/v1/users/${userId}/subscription/checkout?locale=en`,
        idempotencyKey: key,
        body: { ...body, checkoutSnapshot: SNAPSHOT },
      }),
    ]);
  });

  it("forwards no consent when the request carries none", async () => {
    const userId = await insertAccount(suite.sql);
    suite.reply = () => ({ status: 200, body: { data: { url: CASHIER } } });
    const body = { tier: "pro", period: "year", return_url: RETURN_URL };

    const res = await send(userId, "POST", "/account/subscription/checkout", body, `k-${randomUUID()}`);

    expect(res.status).toBe(200);
    expect(suite.received).toHaveLength(1);
    expect(suite.received[0]!.body).toEqual({ ...body, checkoutSnapshot: SNAPSHOT });
  });
});

describe("a prepaid upgrade change (CP-C3)", () => {
  it("forwards consented: true with the return address", async () => {
    const userId = await insertAccount(suite.sql);
    const key = `k-${randomUUID()}`;
    suite.reply = () => ({ status: 200, body: { url: CASHIER } });
    const body = { tier: "team", period: "month", return_url: RETURN_URL, consented: true };

    const res = await send(userId, "POST", "/account/subscription/change", body, key);

    expect(res.status).toBe(200);
    expect(suite.received).toEqual([
      expect.objectContaining({
        method: "POST",
        path: `/v1/users/${userId}/subscription/change?locale=en`,
        idempotencyKey: key,
        body: expect.objectContaining({ tier: "team", period: "month", return_url: RETURN_URL, consented: true }) as unknown,
      }),
    ]);
  });

  it("forwards no consent when the request carries none", async () => {
    const userId = await insertAccount(suite.sql);
    suite.reply = () => ({ status: 200, body: { url: CASHIER } });

    await send(userId, "POST", "/account/subscription/change", { tier: "team", period: "month", return_url: RETURN_URL }, `k-${randomUUID()}`);

    expect(suite.received).toHaveLength(1);
    expect(suite.received[0]!.body).not.toHaveProperty("consented");
  });
});

describe("the confirm answer for a reversed prepaid order (CP-C4)", () => {
  it("passes outcome: reversed through unchanged, with no conversion", async () => {
    const userId = await insertAccount(suite.sql);
    suite.reply = (req) =>
      req.path.includes("/subscription/confirm")
        ? { status: 200, body: { data: { conversion: null, outcome: "reversed" } } }
        : { status: 503, body: {} };

    const res = await send(userId, "POST", "/account/subscription/confirm", { session_id: randomUUID() });

    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Record<string, unknown> };
    expect(json.data).toMatchObject({ conversion: null, outcome: "reversed" });
  });

  it("adds no outcome to a confirm the billing service fulfilled", async () => {
    const userId = await insertAccount(suite.sql);
    suite.reply = (req) =>
      req.path.includes("/subscription/confirm")
        ? { status: 200, body: { data: { conversion: { transactionId: "p1", amountCents: 4900, currency: "cny" } } } }
        : { status: 503, body: {} };

    const res = await send(userId, "POST", "/account/subscription/confirm", { session_id: randomUUID() });

    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Record<string, unknown> };
    expect(json.data).not.toHaveProperty("outcome");
  });
});
