// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { db, initCore, getHonouredTierForUser, getEnterpriseMembershipProfile, getEnterpriseMembershipList, getMembershipReadingForUser, getMembershipForUser, getLimitsForStudio, getStudioStorageQuota, getMembershipLimits, lockAccountPlan, membershipReadingsAt, writeOrdinaryMembershipGrant, revokeOrdinaryMembershipGrant } from "@breatic/core";
import type { MembershipTier } from "@breatic/shared";
import { waitUntilBlockedOn } from "./lock-probe.js";

let sql: ReturnType<typeof postgres>;

/** Seed one independent account and its currently administered Studio. */
async function account(tier: MembershipTier): Promise<{ userId: string; studioId: string }> {
  const userId = randomUUID();
  const studioId = randomUUID();
  await sql`insert into users(id,email,membership_tier) values(${userId},${`${userId}@example.test`},${tier})`;
  await sql`insert into studios(id,created_by_user_id,slug,name,type) values(${studioId},${userId},${studioId},'Ordinary grant test','team')`;
  await sql`insert into studio_members(studio_id,user_id,role) values(${studioId},${userId},'admin')`;
  return { userId, studioId };
}

/** Seed a retained manual fact without changing the subscription-owned stored tier. */
async function grant(userId: string, tier: "pro" | "team", expiresAt = "2099-01-01T00:00:00Z", revokedAt: string | null = null): Promise<void> {
  await sql`insert into ordinary_membership_grants(user_id,tier,expires_at,entry_timezone,revision,granted_at,revoked_at,last_operation_key)
    values(${userId},${tier},${expiresAt},'UTC',1,now(),${revokedAt},${`bo-${randomUUID()}`})`;
}

/** Seed one paid subscription through the existing product projection schema. */
async function subscription(userId: string, tier: MembershipTier): Promise<void> {
  await sql`insert into subscriptions(user_id,stripe_subscription_id,tier,period,status,current_period_end,cancel_at_period_end)
    values(${userId},${`sub-${randomUUID()}`},${tier},'month','active','2099-01-01',false)`;
}

beforeAll(async () => {
  initCore(process.env);
  sql = postgres(inject("DATABASE_URL"), { max: 4 });
  // These global scans need their own dataset: earlier suites deliberately
  // retain malformed enterprise facts to exercise their refusal paths.
  await sql`truncate users cascade`;
});
afterAll(async () => { await sql?.end({ timeout: 1 }); });

describe("ordinary manual membership facts in canonical SQL reads", () => {
  it.each(["base", "pro", "team"] as const)("retains the legacy %s reading when no grant row exists", async (tier) => {
    const { userId, studioId } = await account(tier);
    expect(await getHonouredTierForUser(userId)).toBe(tier);
    expect(await getLimitsForStudio(studioId)).toEqual(getMembershipLimits(tier));
  });

  it("uses one manual fact in account, profile, Studio and locked quota readings", async () => {
    const { userId, studioId } = await account("base");
    await grant(userId, "team");
    const limits = getMembershipLimits("team");
    expect(await getMembershipReadingForUser(userId)).toMatchObject({ storedTier: "base", effectiveTier: "team", limits, storageBytes: limits.storage_bytes });
    expect(await getHonouredTierForUser(userId)).toBe("team");
    expect(await getEnterpriseMembershipProfile(userId)).toMatchObject({ snapshot: { userId, storedTier: "base", enterprise: null }, reading: { effectiveTier: "team", limits } });
    expect(await getMembershipForUser(userId)).toEqual({ tier: "team", limits, storageLimitBytes: limits.storage_bytes });
    expect(await getLimitsForStudio(studioId)).toEqual(limits);
    expect(await db.transaction((tx) => lockAccountPlan(userId, tx).then(({ limits }) => limits))).toEqual(limits);
    expect(await getStudioStorageQuota(studioId)).toEqual({ adminUserId: userId, storageBytes: limits.storage_bytes, enterprise: false });
    const [raw] = await sql`select membership_tier from users where id=${userId}`;
    expect(raw?.membership_tier).toBe("base");
  });

  it.each([
    { state: "expired", expiresAt: "2000-01-01T00:00:00Z", revokedAt: null },
    { state: "revoked", expiresAt: "2099-01-01T00:00:00Z", revokedAt: "2026-01-01T00:00:00Z" },
  ])("retains the $state row and falls back from raw Team to base", async ({ expiresAt, revokedAt }) => {
    const { userId, studioId } = await account("team");
    await grant(userId, "pro", expiresAt, revokedAt);
    expect(await getHonouredTierForUser(userId)).toBe("base");
    expect(await getLimitsForStudio(studioId)).toEqual(getMembershipLimits("base"));
    const rows = await sql`select tier, revoked_at, deleted_at from ordinary_membership_grants where user_id=${userId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tier: "pro", deleted_at: null });
    await subscription(userId, "pro");
    expect(await getHonouredTierForUser(userId)).toBe("pro");
  });

  it.each([
    { paid: "team" as const, manual: "pro" as const },
    { paid: "pro" as const, manual: "team" as const },
  ])("uses Team for paid $paid and manual $manual from the same facts", async ({ paid, manual }) => {
    const { userId, studioId } = await account("base");
    await grant(userId, manual);
    await subscription(userId, paid);
    expect(await getHonouredTierForUser(userId)).toBe("team");
    expect(await getLimitsForStudio(studioId)).toEqual(getMembershipLimits("team"));
  });

  it("resolves the current Studio administrator instead of the creator's manual grant", async () => {
    const creator = await account("base");
    const current = await account("base");
    await grant(creator.userId, "team");
    await grant(current.userId, "pro");
    await sql`update studio_members set role='maintainer' where studio_id=${creator.studioId} and user_id=${creator.userId}`;
    await sql`insert into studio_members(studio_id,user_id,role) values(${creator.studioId},${current.userId},'admin')`;
    expect(await getLimitsForStudio(creator.studioId)).toEqual(getMembershipLimits("pro"));
    expect((await getStudioStorageQuota(creator.studioId)).adminUserId).toBe(current.userId);
  });

  it("keeps manual facts in batched entitlement snapshots", async () => {
    const { userId } = await account("base");
    await grant(userId, "team");
    const readings = [];
    for await (const reading of membershipReadingsAt(new Date("2026-11-30T00:00:00Z"), 2)) readings.push(reading);
    expect(readings.find((reading) => reading.userId === userId)).toMatchObject({ effectiveTier: "team", limits: getMembershipLimits("team"), settlementProtected: false });
  });

  it("keeps special subscription results in enterprise pagination after explicit ordinary takeover", async () => {
    const { userId } = await account("base");
    await grant(userId, "pro");
    await subscription(userId, "enterprise");
    expect(await getHonouredTierForUser(userId)).toBe("enterprise");
    const page = await getEnterpriseMembershipList(1, 25, 2);
    expect(page.accounts.map((profile) => profile.account.id)).toContain(userId);
    expect(page.accounts.find((profile) => profile.account.id === userId)?.reading.effectiveTier).toBe("enterprise");
  });

  it("takes the existing account lock before resolving a concurrently revised manual grant", async () => {
    const { userId } = await account("base");
    await grant(userId, "team");
    let result: Promise<unknown> | undefined;
    await sql.begin(async (gate) => {
      await gate`select id from users where id=${userId} for update`;
      result = db.transaction((tx) => lockAccountPlan(userId, tx).then(({ limits }) => limits));
      await waitUntilBlockedOn(sql, ["users", "for update"]);
      await gate`update ordinary_membership_grants set revoked_at=now(),revision=2 where user_id=${userId}`;
    });
    expect(await result).toEqual(getMembershipLimits("base"));
  });
});

describe("ordinary manual membership repository writes", () => {
  it("creates a grant with one explicit operation clock and no raw-tier mutation", async () => {
    const { userId } = await account("base");
    const now = new Date("2026-11-30T03:00:00.123Z");
    const key = `bo-${randomUUID()}`;
    const body = { tier: "team" as const, expiresAt: "2099-01-01T00:00:00.000Z", entryTimezone: "Asia/Singapore" };
    const saved = await db.transaction((tx) => writeOrdinaryMembershipGrant(userId, body, 1, key, now, tx));
    expect(saved).toEqual({ ...body, revision: 1, grantedAt: now.toISOString(), revokedAt: null, createdAt: now.toISOString(), updatedAt: now.toISOString(), lastOperationKey: key });
    expect(await getHonouredTierForUser(userId)).toBe("team");
    const [raw] = await sql`select membership_tier from users where id=${userId}`;
    expect(raw?.membership_tier).toBe("base");
  });

  it("upserts the one retained row and preserves its original creation instant", async () => {
    const { userId } = await account("team");
    const first = new Date("2026-11-30T03:01:00.001Z");
    const next = new Date("2026-11-30T03:02:00.002Z");
    const initial = { tier: "pro" as const, expiresAt: "2099-01-01T00:00:00.000Z", entryTimezone: "UTC" };
    await db.transaction((tx) => writeOrdinaryMembershipGrant(userId, initial, 1, `bo-${randomUUID()}`, first, tx));
    await sql`update ordinary_membership_grants set revoked_at=${first.toISOString()}::timestamptz where user_id=${userId}`;
    const key = `bo-${randomUUID()}`;
    const body = { ...initial, tier: "team" as const, expiresAt: "2099-02-01T00:00:00.000Z" };
    const saved = await db.transaction((tx) => writeOrdinaryMembershipGrant(userId, body, 2, key, next, tx));
    expect(saved).toEqual({ ...body, revision: 2, grantedAt: next.toISOString(), revokedAt: null, createdAt: first.toISOString(), updatedAt: next.toISOString(), lastOperationKey: key });
    expect(await sql`select user_id from ordinary_membership_grants where user_id=${userId}`).toHaveLength(1);
  });

  it("retains all grant terms when revoking and advances only the operation fields", async () => {
    const { userId } = await account("team");
    const first = new Date("2026-11-30T03:03:00.003Z");
    const next = new Date("2026-11-30T03:04:00.004Z");
    const body = { tier: "team" as const, expiresAt: "2099-01-01T00:00:00.000Z", entryTimezone: "Asia/Singapore" };
    await db.transaction((tx) => writeOrdinaryMembershipGrant(userId, body, 1, `bo-${randomUUID()}`, first, tx));
    const key = `bo-${randomUUID()}`;
    const saved = await db.transaction((tx) => revokeOrdinaryMembershipGrant(userId, 2, key, next, tx));
    expect(saved).toEqual({ ...body, revision: 2, grantedAt: first.toISOString(), revokedAt: next.toISOString(), createdAt: first.toISOString(), updatedAt: next.toISOString(), lastOperationKey: key });
    expect(await getHonouredTierForUser(userId)).toBe("base");
    expect(await sql`select user_id from ordinary_membership_grants where user_id=${userId}`).toHaveLength(1);
  });

  it("rolls back the manual fact with its caller's transaction", async () => {
    const { userId } = await account("pro");
    await expect(db.transaction(async (tx) => {
      await writeOrdinaryMembershipGrant(userId, { tier: "team", expiresAt: "2099-01-01T00:00:00.000Z", entryTimezone: "UTC" }, 1, `bo-${randomUUID()}`, new Date(), tx);
      throw new Error("Caller decision failed");
    })).rejects.toThrow("Caller decision failed");
    expect(await sql`select user_id from ordinary_membership_grants where user_id=${userId}`).toHaveLength(0);
    expect(await getHonouredTierForUser(userId)).toBe("pro");
  });
});
