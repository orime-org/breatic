// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountConsumerInput } from "@breatic/core";

const mocks = vi.hoisted(() => ({
  user: { id: "00000000-0000-4000-8000-000000002264", email: "actor@example.test", membershipTier: "base", locale: "en" },
  identity: vi.fn(), register: vi.fn(), release: vi.fn(), isActive: vi.fn(), userById: vi.fn(), userByToken: vi.fn(),
  input: null as AccountConsumerInput | null, slow: Promise.resolve(), runRecords: vi.fn(),
}));
vi.mock("@sentry/node", () => ({ setUser: vi.fn() }));
vi.mock("@server/middleware/session-cookie.js", () => ({ readSessionCookie: () => "token" }));
vi.mock("@server/modules", () => ({ authService: { getUserById: mocks.userById, getUserByToken: mocks.userByToken } }));
vi.mock("@breatic/core", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  getRedis: () => ({}), readSessionIdentity: mocks.identity, registerAccountConsumer: mocks.register,
}));
import { AccountAccessError, createRunOnce, loadLocales } from "@breatic/core";
import { requireAuth, sessionEndedResponse, settleOpenRequests, type AuthVariables } from "../auth.js";
import { errorHandler } from "../error-handler.js";
loadLocales();

type Variables = AuthVariables & { accountIdentity: { userId: string; accessVersion: number } };

/** The real run-once: its first Redis call claims the press, its second stores the answer. */
const once = createRunOnce({ redis: () => ({ eval: mocks.runRecords }) as never, keyPrefix: () => "test", leaseMs: () => 30_000, report: () => {} })("project");

/** A press that carries its key. */
const PRESS = { method: "POST", headers: { "Idempotency-Key": "11111111-1111-4111-8111-111111111111" }, body: "{}" };

/** The real middleware with only its IO boundaries isolated. */
function app(): Hono<{ Variables: Variables }> {
  const found = new Hono<{ Variables: Variables }>(); found.onError(errorHandler);
  found.get("/identity", requireAuth, (c) => c.json({ identity: c.get("accountIdentity") }));
  found.get("/changed", requireAuth, (c) => { mocks.isActive.mockReturnValue(false); mocks.identity.mockResolvedValue(null); return c.json({ secret: "after-freeze" }); });
  found.get("/interrupted", requireAuth, (c) => { mocks.isActive.mockReturnValue(false); void mocks.input!.stop("interrupted"); return c.json({ secret: "finished" }); });
  found.post("/interrupted-press", requireAuth, once, (c) => { mocks.isActive.mockReturnValue(false); return c.json({ task: "created" }, 201); });
  found.post("/checked-press", requireAuth, once, (c) => { mocks.identity.mockRejectedValue(new Error("redis is away")); return c.json({ task: "created" }, 201); });
  found.post("/broken-press", requireAuth, async (c, next) => { await next(); mocks.isActive.mockReturnValue(false); c.res = new Response(new ReadableStream({ start(controller) { controller.error(new Error("broken off")); } }), c.res); }, once, (c) => c.json({ task: "created" }, 201));
  found.get("/long", requireAuth, () => new Response(new ReadableStream()));
  found.get("/stopped", requireAuth, (c) => { void mocks.input!.stop("access_ended"); return c.json({ secret: "after-freeze" }); });
  found.get("/slow", requireAuth, async (c) => { await mocks.slow; return c.json({ saved: true }); });
  found.get("/events", requireAuth, () => new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } }));
  found.post("/end-session", requireAuth, (c) => { c.header("Set-Cookie", "session=; Max-Age=0"); void c.res; mocks.isActive.mockReturnValue(false); mocks.identity.mockResolvedValue(null); return sessionEndedResponse(c); });
  found.post("/replaced-receipt", requireAuth, (c) => { mocks.identity.mockResolvedValue(null); sessionEndedResponse(c); return c.json({ secret: "must-stay-private" }); });
  return found;
}

beforeEach(() => {
  vi.clearAllMocks(); mocks.input = null;
  mocks.userById.mockResolvedValue(mocks.user); mocks.userByToken.mockResolvedValue(mocks.user);
  mocks.identity.mockResolvedValue({ userId: mocks.user.id, accessVersion: 3 });
  mocks.runRecords.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(1);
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
  it("answers that the service is unavailable, not that the session ended, when its own lease was interrupted", async () => {
    const response = await app().request("/interrupted");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 503, reason: "interrupted", message: "The service is unavailable right now. Please try again shortly." } });
    expect(mocks.release.mock.calls).toEqual([[]]);
  });
  it("does not call an interrupted answer the press's final one, so the page asks again with the same key", async () => {
    const response = await app().request("/interrupted-press", PRESS);
    expect(response.status).toBe(503);
    expect(response.headers.has("Idempotency-Status")).toBe(false);
  });
  it.each([
    ["the session cannot be read again", "/checked-press"],
    ["an inner guard's body was broken off first", "/broken-press"],
  ])("does not call the answer final when %s", async (_what, path) => {
    const response = await app().request(path, PRESS);
    expect(response.status).toBe(500);
    expect(response.headers.has("Idempotency-Status")).toBe(false);
  });
  it.each([
    ["interrupted", "/interrupted-press", 503],
    ["the session cannot be read again", "/checked-press", 500],
  ])("keeps the answer final when it could not be stored either, so the press is not run twice: %s", async (_what, path, status) => {
    mocks.runRecords.mockReset().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("redis is away"));
    const response = await app().request(path, PRESS);
    expect(response.status).toBe(status);
    expect(response.headers.get("Idempotency-Status")).toBe("done");
  });
  it("breaks off a body being sent without calling the session ended", async () => {
    const response = await app().request("/long");
    const reading = response.text();
    void mocks.input!.stop("interrupted");
    await expect(reading).rejects.toThrow("Response stopped with its account consumer");
    expect(mocks.release.mock.calls).toEqual([[]]);
  });
  it("answers that the session ended when account control stopped the request", async () => {
    const response = await app().request("/stopped");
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

describe("settling open requests at shutdown", () => {
  /** Whether a promise has settled after the queued work ran. */
  async function settled(work: Promise<void>): Promise<boolean> {
    let done = false;
    void work.then(() => { done = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    return done;
  }

  it("waits until an ordinary request has been answered in full", async () => {
    let finish!: () => void;
    mocks.slow = new Promise<void>((resolve) => { finish = resolve; });
    const answering = app().request("/slow");
    await vi.waitFor(() => expect(mocks.input).not.toBeNull());
    const settling = settleOpenRequests(5_000);
    expect(await settled(settling)).toBe(false);
    finish();
    const response = await answering;
    expect(await settled(settling)).toBe(false);
    expect(await response.json()).toEqual({ saved: true });
    await settling;
  });

  it("stops waiting at its own limit", async () => {
    let finish!: () => void;
    mocks.slow = new Promise<void>((resolve) => { finish = resolve; });
    const answering = app().request("/slow");
    await vi.waitFor(() => expect(mocks.input).not.toBeNull());
    await settleOpenRequests(20);
    finish();
    expect(await (await answering).json()).toEqual({ saved: true });
  });

  it("does not wait for an event stream or a refused request", async () => {
    await app().request("/events");
    mocks.register.mockRejectedValueOnce(new AccountAccessError("account_frozen"));
    await app().request("/identity");
    await settleOpenRequests(60_000);
  });
});
