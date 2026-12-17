// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The browser's zone on a prepaid renewal checkout or upgrade change reaches the billing service unchanged, as a
 * credit pack's checkout carries it, so the billing service can store it on the order and write the mails about it,
 * a payment sent back included, in the user's local time (inner#2158 §9, §13; CP-T3). A request without one forwards
 * none.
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

const suite = useCommerceApp("prepaid-membership-time-zone");

const CASHIER = "https://pay.example.test/pay/22222222-2222-4222-8222-222222222222";
const RETURN_URL = "https://app.example.test/s/mine?membership=open";

/**
 * Send one request to the product as a signed-in account.
 * @param userId - The account.
 * @param path - The web path under `/api/v1`.
 * @param body - The JSON body.
 * @returns The response.
 */
async function post(userId: string, path: string, body: unknown): Promise<Response> {
  return suite.app.request(`/api/v1${path}`, {
    method: "POST",
    headers: { cookie: await loginCookie(userId), "content-type": "application/json", "idempotency-key": `k-${randomUUID()}` },
    body: JSON.stringify(body),
  });
}

describe("the browser's zone on a prepaid membership request (CP-T3)", () => {
  it.each([
    { name: "renewal checkout", web: "/account/subscription/checkout", billing: "/subscription/checkout", body: { tier: "pro", period: "year" } },
    { name: "upgrade change", web: "/account/subscription/change", billing: "/subscription/change", body: { tier: "team", period: "month" } },
  ])("forwards time_zone unchanged with a $name", async ({ web, billing, body }) => {
    const userId = await insertAccount(suite.sql);
    suite.reply = () => ({ status: 200, body: { data: { url: CASHIER } } });

    const res = await post(userId, web, { ...body, return_url: RETURN_URL, consented: true, time_zone: "Asia/Shanghai" });

    expect(res.status).toBe(200);
    expect(suite.received).toHaveLength(1);
    expect(suite.received[0]!.path).toBe(`/v1/users/${userId}${billing}?locale=en`);
    expect(suite.received[0]!.body).toMatchObject({ ...body, return_url: RETURN_URL, consented: true, time_zone: "Asia/Shanghai" });
  });

  it.each([
    { name: "renewal checkout", web: "/account/subscription/checkout", body: { tier: "pro", period: "year" } },
    { name: "upgrade change", web: "/account/subscription/change", body: { tier: "team", period: "month" } },
  ])("forwards no time_zone with a $name that carries none", async ({ web, body }) => {
    const userId = await insertAccount(suite.sql);
    suite.reply = () => ({ status: 200, body: { data: { url: CASHIER } } });

    const res = await post(userId, web, { ...body, return_url: RETURN_URL, consented: true });

    expect(res.status).toBe(200);
    expect(suite.received).toHaveLength(1);
    expect(suite.received[0]!.body).not.toHaveProperty("time_zone");
  });

  it.each([
    { name: "renewal checkout", web: "/account/subscription/checkout", body: { tier: "pro", period: "year" } },
    { name: "upgrade change", web: "/account/subscription/change", body: { tier: "team", period: "month" } },
  ])("refuses a $name whose time_zone is longer than 64 characters and forwards nothing", async ({ web, body }) => {
    const userId = await insertAccount(suite.sql);

    const res = await post(userId, web, { ...body, return_url: RETURN_URL, consented: true, time_zone: "x".repeat(65) });

    // Every product route answers a body that fails its schema with 422 (`validate` in @breatic/core).
    expect(res.status).toBe(422);
    expect(suite.received).toEqual([]);
  });
});
