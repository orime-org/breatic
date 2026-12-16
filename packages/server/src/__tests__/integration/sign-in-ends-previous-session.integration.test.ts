// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Signing in ends the session the browser arrived with (inner#2399) — real PG
 * + Redis.
 *
 * Every page of a browser, on every site that shares the session cookie, runs
 * on whichever session the cookie names. When a sign-in replaces it, the
 * session the other pages were opened with is ended and announced, so collab
 * closes their connections and those pages find out even where no in-browser
 * message reaches them.
 *
 * The pins, 1 and 2 for each way in (email login, email sign-up with and
 * without a code, Google, the desktop exchange), 3 and 4 for email login,
 * since every way in goes through the same `startSession`:
 *
 *   1. The session the request carried is deleted and its id is published.
 *   2. The new session is kept.
 *   3. A request without a session cookie publishes nothing.
 *   4. A cookie naming a session that is already gone publishes nothing and
 *      the sign-in still succeeds.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, inject, vi } from "vitest";
import type * as GoogleAuthLibrary from "google-auth-library";

const sent = vi.hoisted(() => ({ mails: [] as { to: string; text: string }[] }));

vi.mock("@breatic/core", async (importOriginal: () => Promise<Record<string, unknown>>) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sendMail: async (mail: { to: string; text: string }) => {
      sent.mails.push(mail);
      return { status: "sent" };
    },
  };
});

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

// Google's token endpoint and token check are answered here; the begin and
// callback routes run for real.
const google = vi.hoisted(() => ({ getToken: vi.fn(), verifyIdToken: vi.fn() }));
vi.mock("google-auth-library", async (io) => {
  const { googleClientDouble } = await import("./google-redirect-harness.js");
  return googleClientDouble(await io<typeof GoogleAuthLibrary>(), google);
});

import crypto from "node:crypto";
import postgres from "postgres";
import {
  initCore,
  env,
  getRedis,
  getStreamRedis,
  getSession,
  setSession,
  sessionCookieName,
  sessionId,
  sessionsRevokedChannelName,
  loadLocales,
  type Redis,
} from "@breatic/core";
import type { SessionsRevokedEvent } from "@breatic/shared";
import type { Hono } from "hono";

import { PROXY_PEER, withPeer } from "../helpers/peer.js";
import { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } from "./google-redirect-harness.js";
import { answerGoogleFrom, signInWithGoogle } from "./google-redirect-steps.js";

try {
  initCore(process.env);
} catch {
  // Already initialised by another file in this fork.
}
loadLocales();

let sql: ReturnType<typeof postgres>;
let app: Hono;
let subscriber: Redis;
let heard: SessionsRevokedEvent[] = [];
let seq = 0;
const createdEmails: string[] = [];

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 2,
    prepare: false,
    connection: { application_name: "sign-in-ends-previous-session-test" },
  });
  const { createApp } = await import("@server/app.js");
  app = withPeer(createApp(), PROXY_PEER);
  subscriber = getStreamRedis().duplicate();
  subscriber.on("message", (_channel: string, message: string) => {
    heard.push(JSON.parse(message) as SessionsRevokedEvent);
  });
  await subscriber.subscribe(sessionsRevokedChannelName());
});

afterEach(async () => {
  heard = [];
  sent.mails.length = 0;
  // These cases register and sign in more often than the per-address limits allow.
  const throttled = await getRedis().keys(`${env.ENV}:ratelimit:*`);
  if (throttled.length > 0) await getRedis().del(...throttled);
  for (const email of createdEmails.splice(0)) {
    await sql`UPDATE users SET deleted_at = now() WHERE email = ${email} AND deleted_at IS NULL`;
  }
});

afterAll(async () => {
  initCore(process.env);
  await subscriber?.quit();
  await sql?.end({ timeout: 5 });
});

/**
 * A fresh address this suite owns.
 * @returns The address.
 */
function freshEmail(): string {
  const email = `previous-session-${Date.now()}-${seq++}@example.test`;
  createdEmails.push(email);
  return email;
}

/**
 * A verified account with a personal studio and no password.
 * @returns Its id.
 * @throws {Error} if an insert fails.
 */
async function account(): Promise<string> {
  const email = freshEmail();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${email}, true) RETURNING id
  `;
  const userId = row!.id;
  const [studio] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${userId}, ${`prev-session-${Date.now()}-${seq++}`}, 'personal', 'Personal')
    RETURNING id
  `;
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studio!.id}, ${userId}, 'admin')`;
  return userId;
}

/**
 * Mint a real session for an account.
 * @param userId - The account.
 * @returns The session token.
 * @throws {Error} if Redis is unreachable.
 */
async function session(userId: string): Promise<string> {
  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, userId);
  return token;
}

/**
 * The Cookie header carrying a session.
 * @param token - The session token.
 * @returns The header value.
 */
function cookie(token: string): string {
  return `${sessionCookieName()}=${token}`;
}

/**
 * The session token a response set.
 * @param res - The response.
 * @returns The token, or null when none was set.
 */
function setToken(res: Response): string | null {
  const line = res.headers.getSetCookie().find((c) => c.startsWith(`${sessionCookieName()}=`));
  const value = line?.split(";")[0]?.slice(sessionCookieName().length + 1);
  return value ? decodeURIComponent(value) : null;
}

/**
 * POST a JSON body to an auth route.
 * @param path - The path under `/api/v1/auth`.
 * @param body - The JSON body.
 * @param cookieHeader - The Cookie header, when the browser sends one.
 * @returns The response.
 */
async function post(path: string, body: unknown, cookieHeader?: string): Promise<Response> {
  return await app.request(`/api/v1/auth${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-real-ip": `203.0.113.${(seq++ % 250) + 1}`,
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    body: JSON.stringify(body),
  });
}

/**
 * Wait until the subscriber has heard a given number of announcements.
 * @param count - How many to wait for.
 * @returns What was heard.
 * @throws {Error} when they do not arrive within two seconds.
 */
async function hear(count: number): Promise<SessionsRevokedEvent[]> {
  const deadline = Date.now() + 2000;
  while (heard.length < count) {
    if (Date.now() > deadline) throw new Error(`heard ${heard.length} of ${count} announcements`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return heard;
}

/**
 * Give a publish that should not happen time to arrive.
 * @returns After 150 ms.
 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 150));
}

/**
 * Check that the session the browser arrived with ended and the new one stands.
 * @param previous - The token the request carried.
 * @param previousUser - The account the previous session belonged to.
 * @param res - The sign-in response.
 * @param newUser - The account the sign-in was for.
 */
async function expectPreviousEnded(previous: string, previousUser: string, res: Response, newUser: string): Promise<void> {
  const next = setToken(res);
  expect(next).not.toBeNull();
  expect(next).not.toBe(previous);
  expect(await getSession(getRedis(), previous)).toBeNull();
  expect(await getSession(getRedis(), next!)).toBe(newUser);
  const [event] = await hear(1);
  expect(event).toMatchObject({ type: "sessions:revoked", userId: previousUser, sessionIds: [sessionId(previous)] });
}

describe("signing in by email and password", () => {
  beforeAll(() => {
    initCore({ ...process.env, EMAIL_BACKEND: "disabled" });
  });

  afterAll(() => {
    initCore(process.env);
  });

  /**
   * An account with a password, made through the sign-up route.
   * @returns Its id, address and password.
   */
  async function passwordAccount(): Promise<{ userId: string; email: string; password: string }> {
    const email = freshEmail();
    const password = "password1234";
    const res = await post("/register", { email, password });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { user: { id: string } } };
    heard = [];
    return { userId: body.data.user.id, email, password };
  }

  it("ends the session of the account the browser was signed in as", async () => {
    const before = await account();
    const previous = await session(before);
    const { userId, email, password } = await passwordAccount();

    const res = await post("/login", { email, password }, cookie(previous));

    expect(res.status).toBe(200);
    await expectPreviousEnded(previous, before, res, userId);
  });

  it("ends the previous session when the same account signs in again", async () => {
    const { userId, email, password } = await passwordAccount();
    const previous = await session(userId);

    const res = await post("/login", { email, password }, cookie(previous));

    expect(res.status).toBe(200);
    await expectPreviousEnded(previous, userId, res, userId);
  });

  it("publishes nothing when the browser carried no session", async () => {
    const { email, password } = await passwordAccount();

    const res = await post("/login", { email, password });

    expect(res.status).toBe(200);
    await settle();
    expect(heard).toEqual([]);
  });

  it("still signs in and publishes nothing when the carried session is already gone", async () => {
    const { userId, email, password } = await passwordAccount();
    const gone = crypto.randomBytes(24).toString("hex");

    const res = await post("/login", { email, password }, cookie(gone));

    expect(res.status).toBe(200);
    expect(await getSession(getRedis(), setToken(res)!)).toBe(userId);
    await settle();
    expect(heard).toEqual([]);
  });

  it("ends the previous session when signing up without a code", async () => {
    const before = await account();
    const previous = await session(before);

    const res = await post("/register", { email: freshEmail(), password: "password1234" }, cookie(previous));

    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { user: { id: string } } };
    await expectPreviousEnded(previous, before, res, body.data.user.id);
  });
});

describe("finishing an email sign-up with its code", () => {
  beforeAll(() => {
    initCore({ ...process.env, EMAIL_BACKEND: "console" });
  });

  afterAll(() => {
    initCore(process.env);
  });

  it("ends the session the browser arrived with", async () => {
    const before = await account();
    const previous = await session(before);
    const email = freshEmail();

    const started = await post("/register", { email, password: "password1234" }, cookie(previous));
    expect(started.status).toBe(202);
    const ticket = started.headers.getSetCookie().map((c) => c.split(";")[0]!).find((c) => !c.startsWith(sessionCookieName()));
    const code = /\b(\d{6})\b/.exec(sent.mails.at(-1)?.text ?? "")?.[1];
    expect(code).toBeDefined();

    const res = await post("/register/verify", { code }, `${ticket}; ${cookie(previous)}`);

    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { user: { id: string } } };
    await expectPreviousEnded(previous, before, res, body.data.user.id);
  });
});

describe("signing in with Google", () => {
  beforeAll(() => {
    initCore({ ...process.env, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET });
    answerGoogleFrom(google);
  });

  afterAll(() => {
    initCore(process.env);
  });

  it("ends the session the browser arrived with", async () => {
    const before = await account();
    const previous = await session(before);
    const email = `previous-session-google-${crypto.randomUUID()}@gmail.com`;
    createdEmails.push(email);

    const { res } = await signInWithGoogle(
      app,
      { origin: "http://localhost:8000", realIp: "203.0.113.250" },
      { sub: crypto.randomUUID(), email },
      {},
      { cookie: cookie(previous) },
    );

    const [row] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${email} AND deleted_at IS NULL`;
    await expectPreviousEnded(previous, before, res, row!.id);
  });
});

describe("the desktop client trading a handoff code", () => {
  it("ends the session the desktop client arrived with", async () => {
    const userId = await account();
    const browser = await session(userId);
    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const handoff = await post("/desktop-handoff", { challenge }, cookie(browser));
    expect(handoff.status).toBe(200);
    const { code } = ((await handoff.json()) as { data: { code: string } }).data;

    const before = await account();
    const previous = await session(before);
    const res = await post("/desktop-exchange", { code, verifier }, cookie(previous));

    expect(res.status).toBe(200);
    await expectPreviousEnded(previous, before, res, userId);
    // The browser that handed off keeps its own session.
    expect(await getSession(getRedis(), browser)).toBe(userId);
  });
});
