// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountConsumerInput } from "@breatic/core";

const mocks = vi.hoisted(() => ({
  user: { id: "00000000-0000-4000-8000-000000002264", email: "actor@example.test", membershipTier: "base", locale: "en" },
  identity: vi.fn(), register: vi.fn(), release: vi.fn(), isActive: vi.fn(), userById: vi.fn(), userByToken: vi.fn(),
  input: null as AccountConsumerInput | null,
}));
vi.mock("@sentry/node", () => ({ setUser: vi.fn() }));
vi.mock("@server/middleware/session-cookie.js", () => ({ readSessionCookie: () => "token" }));
vi.mock("@server/modules", () => ({ authService: { getUserById: mocks.userById, getUserByToken: mocks.userByToken } }));
vi.mock("@breatic/core", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  getRedis: () => ({}), readSessionIdentity: mocks.identity, registerAccountConsumer: mocks.register,
}));
import { AccountAccessError, loadLocales } from "@breatic/core";
import { requireAuth, sessionEndedResponse, type AuthVariables } from "../auth.js";
import { errorHandler } from "../error-handler.js";
loadLocales();

type Variables = AuthVariables & { accountIdentity: { userId: string; accessVersion: number } };

/** The real middleware with only its IO boundaries isolated. */
function app(): Hono<{ Variables: Variables }> {
  const found = new Hono<{ Variables: Variables }>(); found.onError(errorHandler);
  found.get("/identity", requireAuth, (c) => c.json({ identity: c.get("accountIdentity") }));
  found.get("/changed", requireAuth, (c) => { mocks.isActive.mockReturnValue(false); mocks.identity.mockResolvedValue(null); return c.json({ secret: "after-freeze" }); });
  found.post("/end-session", requireAuth, (c) => { c.header("Set-Cookie", "session=; Max-Age=0"); void c.res; mocks.isActive.mockReturnValue(false); mocks.identity.mockResolvedValue(null); return sessionEndedResponse(c); });
  found.post("/replaced-receipt", requireAuth, (c) => { mocks.identity.mockResolvedValue(null); sessionEndedResponse(c); return c.json({ secret: "must-stay-private" }); });
  return found;
}

beforeEach(() => {
  vi.clearAllMocks(); mocks.input = null;
  mocks.userById.mockResolvedValue(mocks.user); mocks.userByToken.mockResolvedValue(mocks.user);
  mocks.identity.mockResolvedValue({ userId: mocks.user.id, accessVersion: 3 });
  mocks.isActive.mockReturnValue(true); mocks.release.mockResolvedValue(undefined);
  mocks.register.mockImplementation(async (input: AccountConsumerInput) => { mocks.input = input; return { isActive: mocks.isActive, release: mocks.release }; });
});

describe("authenticated response identity", () => {
  it("carries the exact session version into the request and its protected consumer", async () => {
    const response = await app().request("/identity");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ identity: { userId: mocks.user.id, accessVersion: 3 } });
    expect(mocks.input).toMatchObject({ userId: mocks.user.id, accessVersion: 3, kind: "http" });
    expect(mocks.release.mock.calls).toEqual([[]]);
  });
  it("refuses an invalid identity before reading the account profile", async () => {
    mocks.identity.mockResolvedValue(null);
    const response = await app().request("/identity");
    expect(response.status).toBe(401); expect(mocks.userById.mock.calls).toEqual([]);
  });
  it("does not return a protected ordinary response after the old identity ended", async () => {
    const response = await app().request("/changed");
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { reason: "session_ended" } });
  });
  it("translates an initial frozen admission refusal at the public boundary", async () => {
    mocks.register.mockRejectedValue(new AccountAccessError("account_frozen"));
    const response = await app().request("/identity");
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { reason: "account_frozen" } });
  });
  it("returns only the fixed public receipt after ending the admitted session", async () => {
    const response = await app().request("/end-session", { method: "POST" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: "Logged out" });
    expect(response.headers.get("Set-Cookie")).toBe("session=; Max-Age=0");
    expect(mocks.release.mock.calls).toEqual([[]]);
  });
  it("does not exempt a protected response that replaced the public receipt", async () => {
    const response = await app().request("/replaced-receipt", { method: "POST" });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { reason: "session_ended" } });
  });
  it("does not enter the session-ending handler with an invalid session", async () => {
    mocks.identity.mockResolvedValue(null);
    const response = await app().request("/end-session", { method: "POST" });
    expect(response.status).toBe(401);
    expect(mocks.register).not.toHaveBeenCalled();
  });
});
