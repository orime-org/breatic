// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The prepaid expiry reminder job (inner#2158 §13, PD-34): scheduled the way the deadline sweep is, as a repeating
 * job every `prepaid_expiry_reminder_scan_minutes`, whose failure is logged. One run is one domain round at the
 * database's now, and every line the round hands back is logged, so a bell or mail that failed reaches on-call.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type * as DomainModule from "@breatic/domain";

const h = vi.hoisted(() => ({
  remind: vi.fn<(input: { now: Date }) => Promise<{ level: "info" | "warn" | "error"; event: string; fields: Record<string, unknown> }[]>>(),
  clock: vi.fn<() => Promise<Date>>(),
  error: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  logger: { info: vi.fn(), warn: vi.fn(), error: h.error, debug: vi.fn() },
}));
vi.mock("@breatic/domain", async (importOriginal) => ({
  ...(await importOriginal<typeof DomainModule>()),
  remindExpiringMemberships: h.remind,
  readDatabaseClock: h.clock,
}));

const { MEMBERSHIP_EXPIRY_REMINDER_QUEUE, runMembershipExpiryReminders } = await import("@worker/handlers/membership-expiry-reminder.js");

const entry = readFileSync(resolve(import.meta.dirname, "../../index.ts"), "utf-8")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*"))
  .join("\n");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("one reminder run", () => {
  it("runs the round at the database's now", async () => {
    const now = new Date("2027-01-10T00:00:00.000Z");
    h.clock.mockResolvedValue(now);
    h.remind.mockResolvedValue([]);

    await runMembershipExpiryReminders();

    expect(h.remind).toHaveBeenCalledTimes(1);
    expect(h.remind).toHaveBeenCalledWith({ now });
    expect(h.error).not.toHaveBeenCalled();
  });

  it("logs every line the round hands back", async () => {
    const err = new Error("synthetic");
    h.remind.mockResolvedValue([{ level: "error", event: "membership_expiry_reminder_mail_failed", fields: { err, userId: "u-1" } }]);

    await runMembershipExpiryReminders({ now: new Date("2027-01-10T00:00:00.000Z") });

    expect(h.clock).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ err, userId: "u-1" }), "membership_expiry_reminder_mail_failed");
  });

  it("lets a failed round fail the job, so the queue's failure listener logs it", async () => {
    h.remind.mockRejectedValue(new Error("database down"));
    await expect(runMembershipExpiryReminders({ now: new Date("2027-01-10T00:00:00.000Z") })).rejects.toThrow("database down");
  });
});

describe("the worker entry schedules it (PD-34)", () => {
  it("names its own queue", () => {
    expect(MEMBERSHIP_EXPIRY_REMINDER_QUEUE).toBe("membership-expiry-reminder");
  });

  it("runs a worker on the queue that calls one run, and logs a failed job", () => {
    expect(entry).toMatch(/createWorker[^\n]*\(\s*MEMBERSHIP_EXPIRY_REMINDER_QUEUE\s*,[^\n]*runMembershipExpiryReminders\(\)/);
    expect(entry).toMatch(/logger\.error\([^\n]*"membership_expiry_reminder_failed"\)/);
  });

  it("repeats it every prepaid_expiry_reminder_scan_minutes and logs a failed schedule", () => {
    expect(entry).toMatch(/upsertJobScheduler\([\s\S]{0,200}every:\s*getPrepaidExpiryReminderScanMinutes\(\)\s*\*\s*60_?000/);
    expect(entry).toMatch(/logger\.error\([^\n]*"membership_expiry_reminder_schedule_failed"\)/);
  });
});
