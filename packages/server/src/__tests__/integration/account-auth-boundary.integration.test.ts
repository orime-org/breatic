// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { initCore, loadLocales, getRedis, setSession, sessionCookieName, startAccountConsumers, closeAccountConsumers, requestAccountConsumerFreeze } from "@breatic/core";
import { requireAuth, type AuthVariables } from "@server/middleware/auth.js";
import { errorHandler } from "@server/middleware/error-handler.js";

let sql: ReturnType<typeof postgres>;
const errors: unknown[] = [];

/** A gate controlled by the test rather than elapsed wall time. */
function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Create a real account and an opaque version-zero session. */
async function account(): Promise<{ userId: string; cookie: string }> {
  const userId = randomUUID(); const token = randomUUID();
  await sql`insert into users(id,email,email_verified) values(${userId},${`${userId}@example.test`},true)`;
  await setSession(getRedis(), token, userId);
  return { userId, cookie: `${sessionCookieName()}=${token}` };
}

/** Commit the account fact under the actor lock, matching the management writer. */
async function freeze(userId: string): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${userId}`}))`;
    await tx`update users set frozen_at=now(),freeze_reason='HTTP boundary test',access_version=1 where id=${userId}`;
  });
  await requestAccountConsumerFreeze({ key: `bo-${randomUUID()}`, userId, cutoffVersion: 1 });
}

beforeAll(async () => {
  initCore(process.env); loadLocales(); sql = postgres(inject("DATABASE_URL"), { max: 3 });
  await startAccountConsumers((error) => errors.push(error));
});
afterAll(async () => { await closeAccountConsumers(); await sql?.end({ timeout: 1 }); expect(errors).toEqual([]); });

describe("protected HTTP output uses the fixed admitted account identity", () => {
  it.each([false, true])("refuses a late response after freeze with restored=%s", async (restore) => {
    const { userId, cookie } = await account(); const entered = gate(); const release = gate();
    const app = new Hono<{ Variables: AuthVariables }>(); app.onError(errorHandler);
    app.get("/hold", requireAuth, async (c) => { entered.resolve(); await release.promise; return c.json({ protected: "must stay private", identity: c.get("accountIdentity") }); });
    const requesting = app.request("/hold", { headers: { Cookie: cookie } });
    try {
      await Promise.race([entered.promise, Promise.resolve(requesting).then(() => { throw new Error("Request did not reach the protected handler"); })]);
      await freeze(userId);
      if (restore) await sql`update users set frozen_at=null,freeze_reason=null where id=${userId}`;
    } finally { release.resolve(); }
    const response = await requesting;
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { reason: restore ? "session_ended" : "account_frozen" } });
  });

  it("closes an already returned ordinary body before a later private chunk can leave", async () => {
    const { userId, cookie } = await account(); let cancelled = false;
    const app = new Hono<{ Variables: AuthVariables }>(); app.onError(errorHandler);
    app.get("/body", requireAuth, () => new Response(new ReadableStream<Uint8Array>({ cancel: () => { cancelled = true; } })));
    const response = await app.request("/body", { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const reading = response.arrayBuffer().then((bytes) => ({ bytes }), (error: unknown) => ({ error }));
    await freeze(userId);
    expect(await reading).toMatchObject({ error: expect.any(Error) });
    expect(cancelled).toBe(true);
  });
});
