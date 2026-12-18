// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2438: an account's upstream choice for a media model is stored by model name, so a choice made under a model the
 * catalog retired keeps counting for its replacement, in a run, on the settings page and when the user changes or
 * clears it; a choice under the current name wins over one under a retired name.
 */

import { describe, it, expect, beforeAll, afterAll, inject } from "vitest";
import crypto, { randomBytes } from "node:crypto";
import postgres from "postgres";
import { accountModelUpstreamsRepo, accountProviderKeysRepo, initCore, sealProviderKey } from "@breatic/core";

const SECRET = randomBytes(32);
const RING = { current: "t1", keys: { t1: SECRET } };
const RETIRED = "muse-image-edit";
const CURRENT = "muse-image-2-edit";

let sql: ReturnType<typeof postgres>;

beforeAll(() => {
  initCore({ ...process.env, BYOK_ENABLED: "true", PROVIDER_KEY_SECRET_ID: "t1", PROVIDER_KEY_SECRETS: JSON.stringify({ t1: SECRET.toString("hex") }) });
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false, connection: { application_name: "byok-retired-choices-test" } });
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

/**
 * An account holding a WaveSpeed and an OpenRouter key.
 * @returns The account's id.
 */
async function accountWithKeys(): Promise<string> {
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${`byok-retired-${crypto.randomUUID().slice(0, 8)}@test.local`}, true) RETURNING id
  `;
  for (const upstream of ["wavespeed", "openrouter"]) {
    await accountProviderKeysRepo.saveKey({ userId: user!.id, upstream, ciphertext: sealProviderKey(`${upstream}-key-123456`, RING), displayHint: "k…3456" });
  }
  return user!.id;
}

/**
 * A live choice stored as an earlier release stored it, under the name the model had then.
 * @param userId - The account.
 * @param model - The stored model name.
 * @param upstream - The chosen upstream.
 * @param ago - How long ago it was written.
 * @returns Once stored.
 */
async function storedChoice(userId: string, model: string, upstream: string, ago = "1 hour"): Promise<void> {
  await sql`
    INSERT INTO account_model_upstreams (user_id, model, upstream, created_at, updated_at)
    VALUES (${userId}, ${model}, ${upstream}, now() - ${ago}::interval, now() - ${ago}::interval)
  `;
}

/**
 * The live choices as the settings page lists them.
 * @param userId - The account.
 * @returns Model name to upstream.
 */
async function listed(userId: string): Promise<Record<string, string>> {
  return Object.fromEntries((await accountModelUpstreamsRepo.liveModelUpstreamsFor(userId)).map((c) => [c.model, c.upstream]));
}

describe("an upstream choice saved under a retired model name", () => {
  it("runs the replacement on the chosen upstream and is listed under the replacement's name", async () => {
    const userId = await accountWithKeys();
    await storedChoice(userId, RETIRED, "wavespeed");
    expect(await accountModelUpstreamsRepo.modelUpstreamFor(userId, CURRENT)).toBe("wavespeed");
    expect(await listed(userId)).toEqual({ [CURRENT]: "wavespeed" });
  });

  it("is cleared by clearing the replacement's choice", async () => {
    const userId = await accountWithKeys();
    await storedChoice(userId, RETIRED, "wavespeed");
    expect(await accountModelUpstreamsRepo.setModelUpstream(userId, CURRENT, null)).toBe(true);
    expect(await accountModelUpstreamsRepo.modelUpstreamFor(userId, CURRENT)).toBeNull();
    expect(await listed(userId)).toEqual({});
  });

  it("is replaced, not kept beside, when the replacement's choice changes", async () => {
    const userId = await accountWithKeys();
    await storedChoice(userId, RETIRED, "wavespeed");
    expect(await accountModelUpstreamsRepo.setModelUpstream(userId, CURRENT, "openrouter")).toBe(true);
    expect(await accountModelUpstreamsRepo.modelUpstreamFor(userId, CURRENT)).toBe("openrouter");
    expect(await listed(userId)).toEqual({ [CURRENT]: "openrouter" });
    const [row] = await sql<{ live: number }[]>`SELECT count(*)::int AS live FROM account_model_upstreams WHERE user_id = ${userId} AND deleted_at IS NULL`;
    expect(row?.live).toBe(1);
  });

  it("gives way to a choice under the current name, in a run and on the page", async () => {
    const userId = await accountWithKeys();
    await storedChoice(userId, RETIRED, "wavespeed", "1 minute");
    await storedChoice(userId, CURRENT, "openrouter", "1 day");
    expect(await accountModelUpstreamsRepo.modelUpstreamFor(userId, CURRENT)).toBe("openrouter");
    expect(await listed(userId)).toEqual({ [CURRENT]: "openrouter" });
  });

  it("takes the latest of several retired names that map to one model", async () => {
    const userId = await accountWithKeys();
    await storedChoice(userId, "sync-lipsync-2", "wavespeed", "1 day");
    await storedChoice(userId, "veed-lipsync", "openrouter", "1 minute");
    expect(await accountModelUpstreamsRepo.modelUpstreamFor(userId, "sync-lipsync-3")).toBe("openrouter");
    expect(await listed(userId)).toEqual({ "sync-lipsync-3": "openrouter" });
  });

  it("stays gone once a newer choice under the current name was made, even after that choice's key is deleted", async () => {
    const userId = await accountWithKeys();
    await storedChoice(userId, RETIRED, "wavespeed", "10 days");
    await storedChoice(userId, CURRENT, "openrouter", "1 day");
    await sql`UPDATE account_model_upstreams SET deleted_at = now() WHERE user_id = ${userId} AND upstream = 'openrouter'`;
    expect(await accountModelUpstreamsRepo.modelUpstreamFor(userId, CURRENT)).toBeNull();
    expect(await listed(userId)).toEqual({});
  });

  it("still counts when it is newer than every choice the current name had", async () => {
    const userId = await accountWithKeys();
    await storedChoice(userId, CURRENT, "openrouter", "10 days");
    await sql`UPDATE account_model_upstreams SET deleted_at = now() - interval '9 days' WHERE user_id = ${userId}`;
    await storedChoice(userId, RETIRED, "wavespeed", "1 day");
    expect(await accountModelUpstreamsRepo.modelUpstreamFor(userId, CURRENT)).toBe("wavespeed");
    expect(await listed(userId)).toEqual({ [CURRENT]: "wavespeed" });
  });

  it("writes nothing when the choice sent is the one already read", async () => {
    const userId = await accountWithKeys();
    await storedChoice(userId, RETIRED, "wavespeed");
    expect(await accountModelUpstreamsRepo.setModelUpstream(userId, CURRENT, "wavespeed")).toBe(true);
    const rows = await sql<{ model: string }[]>`SELECT model FROM account_model_upstreams WHERE user_id = ${userId}`;
    expect(rows.map((r) => r.model)).toEqual([RETIRED]);
  });
});
