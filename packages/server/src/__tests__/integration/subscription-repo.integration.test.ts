// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * 订阅行的读写（#106 §5.2）—— 真 PG。
 *
 * 写的那一面只有一个动作：拿 Stripe 给的当前状态，把这条订阅写成那个样子。
 * 它必须**按 Stripe 的订阅 id 收敛到一行** —— 事件会重复送达、会乱序、对账
 * 还会再写一遍同一条订阅，这几条路径全都经这一个函数；它要是每次插一行，
 * 一个账号就会读出好几份会员。
 *
 * 读的那一面要跟状态判定接得上：查出来的行原样喂给 `subscriptionSituation`
 * 就能得出处境。这里连着测这一步，是因为「行存对了」和「处境读对了」各自
 * 绿着、中间接线断掉，是单测永远看不见的那种失败。
 */

import { describe, it, expect, beforeAll, afterAll, inject, vi } from "vitest";

// `ai` is stubbed: the real SDK is replaced with a double that reaches no
// network, so this suite needs no API key and the SDK stays out of its
// module graph.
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

import { TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  db,
  initCore,
  listSubscriptions,
  upsertSubscription,
  subscriptionClock,
  subscriptionSituation,
  tierForSituation,
} from "@breatic/core";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}

// The fixtures below end their paid periods on fixed dates; reading them at a
// moment before those dates keeps the period-end rule out of these cases.
const BEFORE_FIXTURE_PERIODS = subscriptionClock(new Date("2026-08-01T00:00:00Z"));

let sql: ReturnType<typeof postgres>;
let seq = 0;

beforeAll(() => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 4,
    prepare: false,
    connection: { application_name: "subscription-repo-test-driver" },
  });
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

/**
 * Creates a throwaway account.
 * @returns Its id.
 */
async function makeUser(): Promise<string> {
  seq += 1;
  const email = `sub-repo-${Date.now()}-${seq}@example.test`;
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${email}, true)
    RETURNING id
  `;
  return row!.id;
}

/**
 * Removes an account and everything hanging off it.
 * @param userId - The account to remove.
 */
async function dropUser(userId: string): Promise<void> {
  await sql`DELETE FROM subscriptions WHERE user_id = ${userId}`;
  await sql`DELETE FROM users WHERE id = ${userId}`;
}

describe("upsertSubscription (#106 §5.2)", () => {
  it("writes a subscription nobody has seen before", async () => {
    const userId = await makeUser();
    try {
      const periodEnd = new Date("2026-09-18T00:00:00.000Z");
      const stored = await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: `sub_new_${seq}`,
        tier: "pro",
        period: "month",
        status: "active",
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd: false,
        stripeItemId: "si_1",
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });

      expect(stored.tier).toBe("pro");
      expect(stored.status).toBe("active");
      expect(stored.currentPeriodEnd?.toISOString()).toBe(
        periodEnd.toISOString(),
      );
      expect(stored.stripeItemId).toBe("si_1");
    } finally {
      await dropUser(userId);
    }
  });

  it("converges on one row per Stripe subscription", async () => {
    // The webhook, our own calls to Stripe and a redelivery of the same event all
    // arrive here. A second row would read as a second membership.
    const userId = await makeUser();
    const stripeId = `sub_conv_${Date.now()}`;
    try {
      await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: stripeId,
        tier: "pro",
        period: "month",
        status: "incomplete",
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        stripeItemId: "si_1",
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: "https://invoice.example/1",
        observedAt: new Date(),
      });
      const updated = await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: stripeId,
        tier: "pro",
        period: "month",
        status: "active",
        currentPeriodEnd: new Date("2026-09-18T00:00:00.000Z"),
        cancelAtPeriodEnd: false,
        stripeItemId: "si_1",
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });

      expect(updated.status).toBe("active");
      // Cleared, not left behind: the invoice was paid, and a stale link would
      // put "finish paying" on the panel of somebody who is up to date.
      expect(updated.payableInvoiceUrl).toBeNull();
      expect(await listSubscriptions(db, userId)).toHaveLength(1);
    } finally {
      await dropUser(userId);
    }
  });

  it("moves the billing period on a row that already exists", async () => {
    // Moving from monthly to yearly keeps the same Stripe subscription id, so
    // the write that records it lands on the conflict branch. A period left
    // behind there is an account billed for a year and recorded as paying by
    // the month: the panel names the wrong period, the wrong card reads as
    // current, and the yearly card goes on offering a move that was made.
    const userId = await makeUser();
    const stripeId = `sub_period_${Date.now()}`;
    try {
      await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: stripeId,
        tier: "pro",
        period: "month",
        status: "active",
        currentPeriodEnd: new Date("2026-10-18T00:00:00.000Z"),
        cancelAtPeriodEnd: false,
        stripeItemId: "si_1",
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });

      const moved = await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: stripeId,
        tier: "pro",
        period: "year",
        status: "active",
        currentPeriodEnd: new Date("2027-09-18T00:00:00.000Z"),
        cancelAtPeriodEnd: false,
        stripeItemId: "si_1",
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });

      expect(moved.period).toBe("year");
      const [reread] = await listSubscriptions(db, userId);
      expect(reread?.period).toBe("year");
    } finally {
      await dropUser(userId);
    }
  });

  it("records the period a waiting change moves to, and clears it again", async () => {
    // `pending_period` answers "the period this account is moving to", which
    // is a different question from "the period it is on" for as long as the
    // change waits on its invoice. It reaches an existing row the same way
    // the period does.
    const userId = await makeUser();
    const stripeId = `sub_pending_${Date.now()}`;
    /**
     * One write for this subscription, with the waiting change described.
     * @param pendingTier - The tier it is moving to, or null.
     * @param pendingPeriod - The period it is moving to, or null.
     * @returns The stored subscription.
     */
    const write = async (
      pendingTier: "pro" | "team" | null,
      pendingPeriod: "month" | "year" | null,
    ): ReturnType<typeof upsertSubscription> =>
      await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: stripeId,
        tier: "pro",
        period: "month",
        status: "active",
        currentPeriodEnd: new Date("2026-10-18T00:00:00.000Z"),
        cancelAtPeriodEnd: false,
        stripeItemId: "si_1",
        hasPendingUpdate: pendingTier !== null,
        pendingTier,
        pendingPeriod,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });

    try {
      await write(null, null);
      expect((await write("team", "year")).pendingPeriod).toBe("year");
      expect((await write(null, null)).pendingPeriod).toBeNull();
    } finally {
      await dropUser(userId);
    }
  });
});

describe("listSubscriptions (#106 §5.2)", () => {
  it("returns every subscription the account has held, newest first", async () => {
    const userId = await makeUser();
    try {
      await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: `sub_first_${seq}`,
        tier: "pro",
        period: "month",
        status: "canceled",
        currentPeriodEnd: new Date("2026-07-01T00:00:00.000Z"),
        cancelAtPeriodEnd: false,
        stripeItemId: null,
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });
      await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: `sub_second_${seq}`,
        tier: "team",
        period: "month",
        status: "active",
        currentPeriodEnd: new Date("2026-09-18T00:00:00.000Z"),
        cancelAtPeriodEnd: false,
        stripeItemId: null,
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });

      const rows = await listSubscriptions(db, userId);
      expect(rows.map((r) => r.status)).toEqual(["active", "canceled"]);
    } finally {
      await dropUser(userId);
    }
  });

  it("feeds the state reading directly", async () => {
    // The wiring, not either half: rows come out of the database and go into
    // the reading unchanged, and the account's tier follows from that.
    const userId = await makeUser();
    try {
      await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: `sub_wired_${seq}`,
        tier: "team",
        period: "month",
        status: "active",
        currentPeriodEnd: new Date("2026-09-18T00:00:00.000Z"),
        cancelAtPeriodEnd: true,
        stripeItemId: null,
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });

      const { situation, record } = subscriptionSituation(
        await listSubscriptions(db, userId),
        BEFORE_FIXTURE_PERIODS,
      );
      expect(situation).toBe("cancelling");
      expect(tierForSituation(situation, record)).toBe("team");
    } finally {
      await dropUser(userId);
    }
  });

  it("同一个事务里连写两行，处境判定仍挑得出那条活的", async () => {
    // `created_at` 默认取 `now()`，而 `now()` 在一个事务里是**事务开始时刻**，
    // 同事务写的行时间戳一模一样，UUID 主键也不单调 —— 靠排序挑行本来就靠
    // 不住。而 webhook 正是在一个事务里写订阅行、紧接着读回来判档位的。
    // 治法也不是找一个更好的排序键：判定自己按「已付在前、然后档位、然后
    // 周期、最后订阅 id」挑，跟这些行以什么顺序读出来无关。
    const userId = await makeUser();
    const older = `sub_tx_a_${Date.now()}`;
    const newer = `sub_tx_b_${Date.now()}`;
    try {
      await db.transaction(async (tx) => {
        await upsertSubscription(
          tx,
          {
            userId,
            stripeSubscriptionId: older,
            tier: "pro",
            period: "month",
            status: "canceled",
            currentPeriodEnd: null,
            cancelAtPeriodEnd: false,
            stripeItemId: null,
            hasPendingUpdate: false,
            pendingTier: null,
            pendingPeriod: null,
            payableInvoiceUrl: null,
            observedAt: new Date(),
          },
        );
        await upsertSubscription(
          tx,
          {
            userId,
            stripeSubscriptionId: newer,
            tier: "team",
            period: "month",
            status: "active",
            currentPeriodEnd: new Date("2026-09-18T00:00:00.000Z"),
            cancelAtPeriodEnd: false,
            stripeItemId: null,
            hasPendingUpdate: false,
            pendingTier: null,
            pendingPeriod: null,
            payableInvoiceUrl: null,
            observedAt: new Date(),
          },
        );
        const rows = await listSubscriptions(tx, userId);
        const { situation, record } = subscriptionSituation(rows, BEFORE_FIXTURE_PERIODS);
        expect(situation).toBe("active");
        expect(record?.stripeSubscriptionId).toBe(newer);
      });
    } finally {
      await dropUser(userId);
    }
  });

  it("answers with nothing for an account that has never subscribed", async () => {
    const userId = await makeUser();
    try {
      expect(await listSubscriptions(db, userId)).toEqual([]);
      expect(subscriptionSituation(await listSubscriptions(db, userId), BEFORE_FIXTURE_PERIODS).situation).toBe(
        "none",
      );
    } finally {
      await dropUser(userId);
    }
  });

  it("leaves out rows that were soft-deleted", async () => {
    const userId = await makeUser();
    const stripeId = `sub_soft_${Date.now()}`;
    try {
      await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: stripeId,
        tier: "pro",
        period: "month",
        status: "active",
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        stripeItemId: null,
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });
      await sql`
        UPDATE subscriptions SET deleted_at = now()
        WHERE stripe_subscription_id = ${stripeId}
      `;
      expect(await listSubscriptions(db, userId)).toEqual([]);
    } finally {
      await dropUser(userId);
    }
  });
});

describe("两条活订阅同时存在时 (#106 §6.5.5)", () => {
  it("两条都存下来，读的时候挑档位高的那条", async () => {
    // 这张表是 Stripe 的镜像，而 Stripe 允许一个客户同时有两条活订阅。以前
    // 这里有条部分唯一索引拦第二条 —— 它拦不住那个情形发生，只能决定发生时
    // 谁失败，而答案是每个写入方都失败：webhook 的事务连「事件已处理」一起
    // 回滚、路由回 500、Stripe 重投到放弃；对账的事务也回滚，于是这个账号
    // 一条订阅行都不剩、档位掉到 base、面板还请他再订一条，而两笔钱都在扣。
    // 现在两条都存下，由读侧挑一条 —— 他付了两份，给他买到的更高那档。
    const userId = await makeUser();
    try {
      const base = {
        userId,
        currentPeriodEnd: new Date("2026-09-18T00:00:00.000Z"),
        cancelAtPeriodEnd: false,
        stripeItemId: null,
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      };
      const proId = `sub_live_a_${Date.now()}`;
      const teamId = `sub_live_b_${Date.now()}`;
      await upsertSubscription(db, {
        ...base,
        stripeSubscriptionId: proId,
        tier: "pro",
        period: "month",
        status: "active",
      });
      await upsertSubscription(db, {
        ...base,
        stripeSubscriptionId: teamId,
        tier: "team",
        period: "month",
        status: "active",
      });

      const stored = await listSubscriptions(db, userId);
      expect(stored).toHaveLength(2);
      const reading = subscriptionSituation(stored, BEFORE_FIXTURE_PERIODS);
      expect(reading.situation).toBe("active");
      expect(reading.record?.stripeSubscriptionId).toBe(teamId);
    } finally {
      await dropUser(userId);
    }
  });

  it("更新那条活订阅自己不算违反", async () => {
    // 守卫拦的是「再来一条」，不是「改现有这条」—— webhook 每次都在改它。
    const userId = await makeUser();
    const stripeId = `sub_same_live_${Date.now()}`;
    try {
      const write = {
        userId,
        stripeSubscriptionId: stripeId,
        tier: "pro" as const,
        period: "month" as const,
        status: "active" as const,
        currentPeriodEnd: new Date("2026-09-18T00:00:00.000Z"),
        cancelAtPeriodEnd: false,
        stripeItemId: null,
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      };
      await upsertSubscription(db, write);
      const again = await upsertSubscription(db, { ...write, status: "past_due" });
      expect(again.status).toBe("past_due");
    } finally {
      await dropUser(userId);
    }
  });

  it("上一条已经终结之后，可以再订一条", async () => {
    // 验收第 7 条：老用户回来续费。终结的那条留着当账本，不挡新的。
    const userId = await makeUser();
    try {
      await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: `sub_done_${Date.now()}`,
        tier: "pro",
        period: "month",
        status: "canceled",
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        stripeItemId: null,
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });
      const fresh = await upsertSubscription(db, {
        userId,
        stripeSubscriptionId: `sub_again_${Date.now()}`,
        tier: "team",
        period: "month",
        status: "active",
        currentPeriodEnd: new Date("2026-09-18T00:00:00.000Z"),
        cancelAtPeriodEnd: false,
        stripeItemId: null,
        hasPendingUpdate: false,
        pendingTier: null,
        pendingPeriod: null,
        payableInvoiceUrl: null,
        observedAt: new Date(),
      });
      expect(fresh.tier).toBe("team");
      expect(await listSubscriptions(db, userId)).toHaveLength(2);
    } finally {
      await dropUser(userId);
    }
  });
});

describe("the connection a caller hands in (inner#1993)", () => {
  it("writes and reads through a client that is not core's db", async () => {
    // The private service hands its own client; a transaction on this one,
    // rolled back, proves the write went through it and nowhere else.
    const own = drizzle(sql);
    const userId = await makeUser();
    try {
      const rolledBack = own.transaction(async (tx) => {
        const stored = await upsertSubscription(tx, {
          userId,
          stripeSubscriptionId: `sub_own_${seq}`,
          tier: "pro",
          period: "month",
          status: "active",
          currentPeriodEnd: new Date("2026-09-18T00:00:00.000Z"),
          cancelAtPeriodEnd: false,
          stripeItemId: "si_own",
          hasPendingUpdate: false,
          pendingTier: null,
          pendingPeriod: null,
          payableInvoiceUrl: null,
          observedAt: new Date(),
        });
        expect(stored.userId).toBe(userId);
        expect(await listSubscriptions(tx, userId)).toHaveLength(1);
        tx.rollback();
      });
      await expect(rolledBack).rejects.toBeInstanceOf(TransactionRollbackError);
      expect(await listSubscriptions(db, userId)).toHaveLength(0);
    } finally {
      await dropUser(userId);
    }
  });
});
