// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The prepaid expiry reminder round (inner#2158 §13, §14.3 last row), against the migrated product database.
 *
 * A round at `now` reminds every prepaid term ending in `(now, now + prepaid_expiry_reminder_days]`: in one
 * transaction it records `(user_id, period_end)` in `membership_expiry_reminders` and, only when that row was new,
 * writes the `membership.expiring` bell; after the commit it queues the mail and tells the user's pages. So one end
 * date is reminded once whatever runs again or at once, a renewed term is reminded again for its new end, an
 * auto-renewing subscription never is, and a bell that cannot be written leaves nothing behind for the next round
 * to skip (PD-25 to PD-32, invariant I-12). Domain never logs: a failed leg comes back as a line for the worker.
 *
 * Every case judges at its own instant, sixty days after the last, so one case's rows never fall inside another
 * case's window.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import fc from "fast-check";
import type * as core from "@breatic/core";
import type * as notificationRepo from "@domain/notification/notification.repo.js";

/** One mail as the queue received it, with what was committed at that moment. */
interface SentMail {
  to: string;
  subject: string;
  text: string;
  remindersCommitted: number;
  bellsCommitted: number;
}

const ctl = vi.hoisted(() => ({
  bellFailures: 0,
  mailFails: false,
  mailAttempts: 0,
  sent: [] as SentMail[],
  published: [] as { userId: string; remindersCommitted: number }[],
  events: [] as string[],
  /** Set by the concurrency property: every bell write waits for the scheduler to let it through. */
  gate: null as null | (() => Promise<void>),
  /** The raw client that reads what is committed, from outside the round's transaction. */
  committed: null as null | ((userId: string) => Promise<{ reminders: number; bells: number }>),
}));

vi.mock("@domain/notification/notification.repo.js", async (original) => {
  const actual = await original<typeof notificationRepo>();
  return {
    ...actual,
    create: async (...args: Parameters<typeof actual.create>) => {
      if (ctl.gate) await ctl.gate();
      if (ctl.bellFailures > 0) {
        ctl.bellFailures -= 1;
        throw new Error("synthetic bell failure");
      }
      return actual.create(...args);
    },
  };
});
vi.mock("@domain/mail/mail-queue.js", () => ({
  enqueueMail: async (job: { mail: { to: string; subject: string; text: string }; ctx: { userId?: string } }) => {
    ctl.mailAttempts += 1;
    if (ctl.mailFails) throw new Error("synthetic mail queue failure");
    const seen = await ctl.committed!(job.ctx.userId ?? "");
    ctl.events.push("mail");
    ctl.sent.push({ to: job.mail.to, subject: job.mail.subject, text: job.mail.text, remindersCommitted: seen.reminders, bellsCommitted: seen.bells });
  },
}));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof core>();
  return {
    ...actual,
    publishNotificationsChanged: async (userId: string) => {
      const seen = await ctl.committed!(userId);
      ctl.events.push("publish");
      ctl.published.push({ userId, remindersCommitted: seen.reminders });
    },
  };
});

import crypto from "node:crypto";
import { createPgClient, getPrepaidExpiryReminderDays, initCore, loadLocales } from "@breatic/core";
import { remindExpiringMemberships } from "@domain/membership/expiry-reminder.service.js";

const DAY = 86_400_000;

let pg: ReturnType<typeof createPgClient>;
let clock = Date.UTC(2031, 0, 10, 4, 0, 0);

/**
 * A fresh instant for one case, sixty days after the previous one.
 * @returns The instant.
 */
function nextNow(): Date {
  clock += 60 * DAY;
  return new Date(clock);
}

beforeAll(() => {
  initCore(process.env);
  loadLocales();
  pg = createPgClient(inject("DATABASE_URL"), { name: "expiry-reminder", max: 4 });
  ctl.committed = async (userId) => {
    const [reminders] = await pg<{ n: number }[]>`SELECT count(*)::int AS n FROM membership_expiry_reminders WHERE user_id = ${userId}`;
    const [bells] = await pg<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${userId} AND type = 'membership.expiring'`;
    return { reminders: reminders!.n, bells: bells!.n };
  };
});
afterAll(async () => {
  await pg?.end({ timeout: 1 });
});
beforeEach(() => {
  ctl.bellFailures = 0;
  ctl.mailFails = false;
  ctl.mailAttempts = 0;
  ctl.sent.length = 0;
  ctl.published.length = 0;
  ctl.events.length = 0;
  ctl.gate = null;
});

/**
 * An account holding one membership row.
 * @param end - When its period ends.
 * @param planKind - How it is paid for.
 * @returns The account's id and address.
 */
async function holder(end: Date, planKind: "prepaid" | "auto_renewing" = "prepaid"): Promise<{ userId: string; email: string }> {
  const email = `mer-${crypto.randomUUID()}@example.test`;
  const [user] = await pg<{ id: string }[]>`
    INSERT INTO users (email, email_verified, membership_tier, locale) VALUES (${email}, true, 'pro', 'zh-CN') RETURNING id`;
  const userId = user!.id;
  const id = planKind === "prepaid" ? `prepaid_${userId.replaceAll("-", "")}` : `sub_${crypto.randomUUID()}`;
  await pg`INSERT INTO subscriptions (user_id, stripe_subscription_id, tier, period, status, current_period_end, cancel_at_period_end, plan_kind)
    VALUES (${userId}, ${id}, 'pro', 'month', 'active', ${end}, false, ${planKind})`;
  return { userId, email };
}

/**
 * What is stored for one account.
 * @param userId - The account.
 * @returns Its reminder end dates and its expiring bells' payloads.
 */
async function stored(userId: string): Promise<{ ends: Date[]; bells: Record<string, unknown>[] }> {
  const ends = await pg<{ period_end: Date }[]>`SELECT period_end FROM membership_expiry_reminders WHERE user_id = ${userId} ORDER BY period_end`;
  const bells = await pg<{ payload: Record<string, unknown> }[]>`
    SELECT payload FROM notifications WHERE user_id = ${userId} AND type = 'membership.expiring' ORDER BY created_at`;
  return { ends: ends.map((row) => row.period_end), bells: bells.map((row) => row.payload) };
}

describe("one round", () => {
  it("reminds a term ending exactly at the window's far end, then mails and tells the pages after the commit (PD-25)", async () => {
    const now = nextNow();
    const end = new Date(now.getTime() + getPrepaidExpiryReminderDays() * DAY);
    const { userId, email } = await holder(end);

    const lines = await remindExpiringMemberships({ now });

    expect(lines).toEqual([]);
    const { ends, bells } = await stored(userId);
    expect(ends).toEqual([end]);
    expect(bells).toHaveLength(1);
    expect(bells[0]).toMatchObject({ tier: "pro", periodEnd: end.toISOString() });
    expect(ctl.sent).toEqual([expect.objectContaining({ to: email, remindersCommitted: 1, bellsCommitted: 1 })]);
    expect(ctl.sent[0]!.subject).toContain("专业版");
    expect(ctl.published).toEqual([{ userId, remindersCommitted: 1 }]);
    expect(ctl.events).toEqual(["mail", "publish"]);
  });

  it("says in the subject how many days the term has left, not the window's length", async () => {
    const now = nextNow();
    await holder(new Date(now.getTime() + 2.5 * DAY));

    await remindExpiringMemberships({ now });

    expect(ctl.sent).toHaveLength(1);
    expect(ctl.sent[0]!.subject).toContain("3 天后到期");
  });

  it("leaves alone a term ending just past the window, ending now, or already ended (PD-26)", async () => {
    const now = nextNow();
    const days = getPrepaidExpiryReminderDays();
    const accounts = await Promise.all([
      holder(new Date(now.getTime() + days * DAY + 1)),
      holder(new Date(now.getTime())),
      holder(new Date(now.getTime() - DAY)),
    ]);

    expect(await remindExpiringMemberships({ now })).toEqual([]);

    for (const { userId } of accounts) {
      expect(await stored(userId)).toEqual({ ends: [], bells: [] });
    }
    expect(ctl.sent).toEqual([]);
    expect(ctl.published).toEqual([]);
  });

  it("never reminds an auto-renewing subscription inside the window (PD-29)", async () => {
    const now = nextNow();
    const { userId } = await holder(new Date(now.getTime() + 3 * DAY), "auto_renewing");

    await remindExpiringMemberships({ now });

    expect(await stored(userId)).toEqual({ ends: [], bells: [] });
    expect(ctl.sent).toEqual([]);
  });
});

describe("once per end date", () => {
  it("adds nothing in three more rounds (PD-27)", async () => {
    const now = nextNow();
    const end = new Date(now.getTime() + 2 * DAY);
    const { userId } = await holder(end);
    await remindExpiringMemberships({ now });

    for (let round = 0; round < 3; round += 1) {
      await remindExpiringMemberships({ now: new Date(now.getTime() + round * 3_600_000) });
    }

    const { ends, bells } = await stored(userId);
    expect(ends).toEqual([end]);
    expect(bells).toHaveLength(1);
    expect(ctl.sent).toHaveLength(1);
  });

  it("reminds again for the new end once a renewal moved it (PD-28)", async () => {
    const now = nextNow();
    const first = new Date(now.getTime() + getPrepaidExpiryReminderDays() * DAY);
    const { userId } = await holder(first);
    await remindExpiringMemberships({ now });
    const renewed = new Date(now.getTime() + 35 * DAY);
    await pg`UPDATE subscriptions SET current_period_end = ${renewed}, observed_at = now() WHERE user_id = ${userId}`;

    await remindExpiringMemberships({ now: new Date(now.getTime() + 30 * DAY) });

    const { ends, bells } = await stored(userId);
    expect(ends).toEqual([first, renewed]);
    expect(bells.map((bell) => bell.periodEnd)).toEqual([first.toISOString(), renewed.toISOString()]);
    expect(ctl.sent).toHaveLength(2);
  });

  it("holds under rounds running at once, whatever order their steps are let through (PD-30, I-12)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), fc.integer({ min: 2, max: 4 }), async (s, rounds) => {
        const now = nextNow();
        const end = new Date(now.getTime() + DAY);
        const { userId } = await holder(end);
        const sentBefore = ctl.sent.length;
        ctl.gate = () => s.schedule(Promise.resolve(), "bell write");
        try {
          const run = Promise.all(
            Array.from({ length: rounds }, (_, i) => s.schedule(Promise.resolve(), `round ${i}`).then(() => remindExpiringMemberships({ now }))),
          );
          await s.waitFor(run);
        } finally {
          ctl.gate = null;
        }
        const { ends, bells } = await stored(userId);
        expect(ends).toEqual([end]);
        expect(bells).toHaveLength(1);
        expect(ctl.sent.length - sentBefore).toBe(1);
      }),
      { numRuns: 12 },
    );
  });
});

describe("a leg that fails", () => {
  it("rolls the reminder back with a bell that could not be written, and the next round reminds (PD-31)", async () => {
    const now = nextNow();
    const end = new Date(now.getTime() + DAY);
    const { userId } = await holder(end);
    ctl.bellFailures = 1;

    const lines = await remindExpiringMemberships({ now });

    expect(lines).toEqual([expect.objectContaining({ level: "error" })]);
    expect(await stored(userId)).toEqual({ ends: [], bells: [] });
    expect(ctl.sent).toEqual([]);

    expect(await remindExpiringMemberships({ now })).toEqual([]);
    const after = await stored(userId);
    expect(after.ends).toEqual([end]);
    expect(after.bells).toHaveLength(1);
    expect(ctl.sent).toHaveLength(1);
  });

  it("keeps the reminder and the bell when the mail cannot be queued, and does not mail again (PD-32)", async () => {
    const now = nextNow();
    const end = new Date(now.getTime() + DAY);
    const { userId } = await holder(end);
    ctl.mailFails = true;

    const lines = await remindExpiringMemberships({ now });

    expect(lines).toEqual([expect.objectContaining({ level: "error" })]);
    const { ends, bells } = await stored(userId);
    expect(ends).toEqual([end]);
    expect(bells).toHaveLength(1);
    expect(ctl.mailAttempts).toBe(1);

    ctl.mailFails = false;
    await remindExpiringMemberships({ now });
    expect(ctl.mailAttempts).toBe(1);
  });
});
