// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID, createHash } from "node:crypto";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { getRedis, initCore, loadLocales, setSession } from "@breatic/core";
import * as authService from "@server/modules/auth/auth.service.js";
import { issueDesktopHandoff, redeemDesktopHandoff } from "@server/modules/auth/desktop-handoff.service.js";

let sql: ReturnType<typeof postgres>;

/** A test-owned pause between validating the old identity and issuing its replacement. */
function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeAll(() => { initCore(process.env); loadLocales(); sql = postgres(inject("DATABASE_URL"), { max: 3 }); });
afterEach(() => vi.restoreAllMocks());
afterAll(async () => { await sql?.end({ timeout: 1 }); });

describe("desktop credentials retain the browser's admitted identity version", () => {
  it("refuses a handoff validated before freeze and restored before replacement signing", async () => {
    const userId = randomUUID(); const token = randomUUID(); const verifier = randomUUID().replaceAll("-", "").repeat(2);
    await sql`insert into users(id,email,email_verified) values(${userId},${`${userId}@example.test`},true)`;
    await setSession(getRedis(), token, userId);
    const code = await issueDesktopHandoff(userId, createHash("sha256").update(verifier).digest("base64url"), token);
    const entered = gate(); const release = gate();
    const original = authService.getUserById;
    vi.spyOn(authService, "getUserById").mockImplementationOnce(async (id) => { entered.resolve(); await release.promise; return original(id); });
    const redeeming = redeemDesktopHandoff(code, verifier);
    try {
      await Promise.race([entered.promise, redeeming.then(() => { throw new Error("Handoff lookup gate was not entered"); })]);
      await sql`update users set frozen_at=now(),freeze_reason='handoff gap',access_version=1 where id=${userId}`;
      await sql`update users set frozen_at=null,freeze_reason=null where id=${userId}`;
    } finally { release.resolve(); }
    expect(await redeeming).toEqual({ ok: false, reason: "session_gone" });
  });
});
