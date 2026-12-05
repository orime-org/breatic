// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The storage quota gate (#89, membership block five), against real Postgres.
 *
 * One rule decides it: the storage ceiling of the studio admin's tier, less
 * that admin's usage across their whole account; anything left above zero
 * lets the write through. The size of this write is not looked at and nothing
 * is held or reserved, so storage can run past the ceiling, an outcome that
 * was decided and accepted.
 *
 * Four things are pinned here, each one an implementation that reads
 * naturally but judges the wrong thing:
 *
 *   1. The admin is judged, not whoever acts. When an editor uploads into a
 *      team studio the bytes go to the team's pool and the admin's account
 *      total is what counts; however full the editor's own studio is does not.
 *   2. Usage is summed across the account's studios, not this one studio's
 *      bytes. Counting only the current studio lets a write through when the
 *      admin's personal studio is nearly full and the team studio is empty,
 *      although the account is long full.
 *   3. The ceiling comes from the membership reading's effective tier
 *      (resolveMembershipReading). A pro account past its grace window is
 *      judged as base, otherwise storage would be judged as pro and every
 *      other ceiling as base: two standards for one account.
 *   4. An enterprise account with no saved agreement passes, and
 *      getStudioStorageQuota answers storageBytes: null, neither an invented
 *      number nor a 500. An active agreement's
 *      storage_bytes caps it, and an expired one is judged on its fallback
 *      tier (enterprise-agreement-terms).
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  inject,
  vi,
} from "vitest";

vi.mock("ai", () => ({
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

// 记下每一次全账号求和，好断言企业档那条路根本没走到它。
const usageCalls: string[] = [];

vi.mock("@server/modules/asset/assetUsage.service.js", async (io) => {
  const actual = await io<Record<string, unknown>>();
  return {
    ...actual,
    accountStorageUsage: async (userId: string) => {
      usageCalls.push(userId);
      return (actual.accountStorageUsage as (u: string) => Promise<number>)(
        userId,
      );
    },
  };
});

const logged: { line: string; ctx: Record<string, unknown> }[] = [];

vi.mock("@breatic/core", async (io) => {
  const orig = await io<Record<string, unknown>>();
  const real = orig.logger as Record<string, (...a: unknown[]) => void>;
  return {
    ...orig,
    // 转发而不是展开：pino 的方法挂在原型上，`{ ...real }` 只拿得到自有属性，
    // 于是 `logger.error` 会是 undefined —— 而生产代码里正是靠它兜住通知那
    // 一段的失败，替身缺了它，测试就在测替身自己。
    logger: new Proxy(
      {},
      {
        get: (_target, prop: string) => {
          if (prop === "info") {
            return (ctx: Record<string, unknown>, line: string) => {
              logged.push({ line, ctx });
              real.info?.(ctx, line);
            };
          }
          const value = real[prop];
          return typeof value === "function" ? value.bind(real) : value;
        },
      },
    ),
  };
});

import crypto from "node:crypto";
import postgres from "postgres";
import { initCore, loadLocales, getMembershipLimits } from "@breatic/core";
import { assetRepo } from "@breatic/domain";
import { assertStorageAllowance } from "@server/modules/asset/storageQuota.service.js";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}
loadLocales();

let sql: ReturnType<typeof postgres>;
let seq = 0;

beforeAll(() => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 2,
    prepare: false,
    connection: { application_name: "storage-quota-test" },
  });
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

/**
 * A user on a given tier, plus their personal studio.
 * @param tier - The membership tier to stamp on the account.
 * @returns The user id and their personal studio id.
 */
async function insertUser(
  tier: string,
): Promise<{ userId: string; personalStudioId: string }> {
  const [u] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified, membership_tier)
    VALUES (${`sq-${seq++}@example.test`}, true, ${tier})
    RETURNING id
  `;
  const userId = u!.id;
  const [st] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${userId}, ${`sq-p-${seq++}`}, 'personal', 'Personal')
    RETURNING id
  `;
  await sql`
    INSERT INTO studio_members (studio_id, user_id, role)
    VALUES (${st!.id}, ${userId}, 'admin')
  `;
  return { userId, personalStudioId: st!.id };
}

/**
 * A team studio whose current admin is `adminUserId`.
 * @param adminUserId - Who administers it.
 * @returns The studio id.
 */
async function insertTeamStudio(adminUserId: string): Promise<string> {
  const [st] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${adminUserId}, ${`sq-t-${seq++}`}, 'team', 'Team')
    RETURNING id
  `;
  await sql`
    INSERT INTO studio_members (studio_id, user_id, role)
    VALUES (${st!.id}, ${adminUserId}, 'admin')
  `;
  return st!.id;
}

/**
 * A project inside a studio.
 * @param studioId - The studio that owns it.
 * @param createdBy - Whoever created it; not what decides the ceilings.
 * @returns The project id.
 */
async function insertProject(
  studioId: string,
  createdBy: string,
): Promise<string> {
  const [p] = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studioId}, ${createdBy}, 'Project', ${`sq-pr-${seq++}`})
    RETURNING id
  `;
  return p!.id;
}

/**
 * Put `sizeBytes` of registered asset into a studio.
 * @param studioId - Which studio's pool the bytes land in.
 * @param producedBy - The account on the asset row's FK.
 * @param sizeBytes - How many bytes to register.
 */
async function seedAsset(
  studioId: string,
  producedBy: string,
  sizeBytes: number,
): Promise<void> {
  await assetRepo.registerWithDedup({
    studioId,
    producedByUserId: producedBy,
    contentHash: crypto.randomBytes(32).toString("hex"),
    storageKey: `image/2026-08-19/${crypto.randomUUID()}.png`,
    fileUrl: `https://cdn/${crypto.randomUUID()}.png`,
    sizeBytes,
    mimeType: "image/png",
    kind: "image",
    source: "upload",
  });
}

const BASE_STORAGE = getMembershipLimits("base").storage_bytes;
const PRO_STORAGE = getMembershipLimits("pro").storage_bytes;

describe("assertStorageAllowance", () => {
  it("lets a write through while there is room", async () => {
    // 它不回答「还剩多少」—— 那是另一个问题、另一批用户（#120 的属性页）。
    // 这里能观察到的只有「过了」和「没过」，而这正是调用方需要知道的全部。
    const { userId, personalStudioId } = await insertUser("base");
    const projectId = await insertProject(personalStudioId, userId);
    await seedAsset(personalStudioId, userId, 1024);

    await expect(
      assertStorageAllowance(projectId, "upload"),
    ).resolves.toBeUndefined();
  });

  it("refuses with 507 once the account is at its ceiling", async () => {
    const { userId, personalStudioId } = await insertUser("base");
    const projectId = await insertProject(personalStudioId, userId);
    await seedAsset(personalStudioId, userId, BASE_STORAGE);

    // Exactly at the ceiling is already refused: the rule is "more than zero
    // left", so zero left is full (user 2026-08-19).
    await expect(assertStorageAllowance(projectId, "upload")).rejects.toMatchObject({
      statusCode: 507,
    });
  });

  it("judges the studio's admin, not whoever is uploading", async () => {
    // An editor whose OWN personal studio is over their own ceiling uploads
    // into a team studio with room. The bytes land in the team pool, so the
    // team admin's account is what decides — the editor's full personal
    // studio has nothing to do with it.
    const admin = await insertUser("pro");
    const editor = await insertUser("base");
    const teamStudioId = await insertTeamStudio(admin.userId);
    await sql`
      INSERT INTO studio_members (studio_id, user_id, role)
      VALUES (${teamStudioId}, ${editor.userId}, 'maintainer')
    `;
    const projectId = await insertProject(teamStudioId, admin.userId);
    await seedAsset(editor.personalStudioId, editor.userId, BASE_STORAGE);

    // 判操作者的话这里会抛：editor 自己那份正好压满 base 的上限。
    await expect(
      assertStorageAllowance(projectId, "upload"),
    ).resolves.toBeUndefined();
  });

  it("sums the admin's whole account, not just the studio being written to", async () => {
    // The case that tells "account roll-up" apart from "this studio's bytes":
    // the admin's PERSONAL studio is full, the team studio being written to is
    // empty. An implementation that counted only the target studio would let
    // this through while the account is long past its ceiling.
    const admin = await insertUser("base");
    const teamStudioId = await insertTeamStudio(admin.userId);
    const projectId = await insertProject(teamStudioId, admin.userId);
    await seedAsset(admin.personalStudioId, admin.userId, BASE_STORAGE);

    await expect(assertStorageAllowance(projectId, "generate")).rejects.toMatchObject({
      statusCode: 507,
    });
  });

  it("holds a lapsed pro subscription to the base ceiling", async () => {
    // Every other ceiling already honours a subscription that stopped paying
    // long enough ago. Storage must not be the one that keeps the pro number.
    const { userId, personalStudioId } = await insertUser("pro");
    const projectId = await insertProject(personalStudioId, userId);
    await sql`
      INSERT INTO subscriptions (
        user_id, stripe_subscription_id, tier, period, status, current_period_end
      )
      VALUES (
        ${userId}, ${`sub_${seq++}`}, 'pro', 'month',
        'active', now() - interval '400 days'
      )
    `;
    // Between the two ceilings, so it passes on pro's and fails on base's —
    // the assertion cannot be satisfied by either number alone.
    await seedAsset(personalStudioId, userId, BASE_STORAGE + 1);

    await expect(assertStorageAllowance(projectId, "upload")).rejects.toMatchObject({
      statusCode: 507,
    });
  });

  it("does not measure an account it has no ceiling to compare against (enterprise without an agreement)", async () => {
    // An enterprise account with no agreement has no ceiling to compare with,
    // so nobody would read the cross-studio sum: the early return comes before
    // it. Swapping the order back turns this red (the sum would really run).
    const { userId, personalStudioId } = await insertUser("enterprise");
    const projectId = await insertProject(personalStudioId, userId);
    const before = usageCalls.length;

    await assertStorageAllowance(projectId, "upload");

    expect(usageCalls.length).toBe(before);
  });

  it("lets the enterprise tier without an agreement through however much it holds", async () => {
    // The same usage is refused on every tier with a configured ceiling. That
    // the ceiling is null rather than an invented number is pinned on
    // getStudioStorageQuota by membership-tier-lookup; this pins the product
    // rule itself: with no agreement, enterprise passes.
    const { userId, personalStudioId } = await insertUser("enterprise");
    const projectId = await insertProject(personalStudioId, userId);
    await seedAsset(personalStudioId, userId, PRO_STORAGE * 10);

    await expect(
      assertStorageAllowance(projectId, "generate"),
    ).resolves.toBeUndefined();
  });
});

describe("assertStorageAllowance — the refusal's log line", () => {
  beforeEach(() => {
    logged.length = 0;
  });

  it("logs every refusal, including the ones the notice window silences", async () => {
    // The bell is for the admin and is deliberately quietened (storage-full-notice in domain). The log is for whoever
    // is on call, and must not be: otherwise "how often did this gate fire today" has no answer after the first hit.
    const { userId, personalStudioId } = await insertUser("base");
    const projectId = await insertProject(personalStudioId, userId);
    await seedAsset(personalStudioId, userId, BASE_STORAGE);

    await expect(assertStorageAllowance(projectId, "upload")).rejects.toMatchObject({ statusCode: 507 });
    await expect(assertStorageAllowance(projectId, "upload")).rejects.toMatchObject({ statusCode: 507 });

    const lines = logged.filter((l) => l.line === "storage_quota_exceeded");
    expect(lines).toHaveLength(2);
    expect(lines[0]!.ctx).toMatchObject({ adminUserId: userId, purpose: "upload" });
    const rows = await sql`
      SELECT 1 FROM notifications WHERE user_id = ${userId} AND type = 'storage.quota_exceeded'
    `;
    expect(rows).toHaveLength(1);
  });
});
