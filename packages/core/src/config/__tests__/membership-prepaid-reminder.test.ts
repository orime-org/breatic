// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The prepaid expiry reminder's two figures in `config/membership.yaml` (inner#2158 §13, §21 Q-scan-minutes): how
 * many days ahead the reminder goes out, 5 when the file leaves it out, and how often the scan runs, 60 minutes when
 * left out (PD-24). The tracked file must load, and the getters read what it says.
 */

import { describe, expect, it } from "vitest";
import {
  getMembershipConfig,
  getPrepaidExpiryReminderDays,
  getPrepaidExpiryReminderScanMinutes,
  membershipConfigSchema,
} from "@core/config/membership.js";

/**
 * One tier's ceilings.
 * @returns A complete tier block.
 */
function tier(): Record<string, number> {
  return { team_studios: 1, projects_per_studio: 10, concurrent_editors: 2, studio_members: 5, project_members: 4, storage_bytes: 1024, running_tasks_per_user: 2 };
}

/**
 * A config with neither reminder figure.
 * @param over - Top-level fields to add.
 * @returns The config object.
 */
function config(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { default_tier: "base", tiers: { base: tier(), pro: tier(), team: tier(), self_hosted: tier() }, stale_after_days: 14, ...over };
}

describe("prepaid expiry reminder figures (PD-24)", () => {
  it("defaults the reminder window to 5 days and the scan to every 60 minutes", () => {
    expect(membershipConfigSchema.parse(config())).toMatchObject({ prepaid_expiry_reminder_days: 5, prepaid_expiry_reminder_scan_minutes: 60 });
  });

  it("reads the figures a deployment writes", () => {
    expect(membershipConfigSchema.parse(config({ prepaid_expiry_reminder_days: 3, prepaid_expiry_reminder_scan_minutes: 15 }))).toMatchObject({
      prepaid_expiry_reminder_days: 3,
      prepaid_expiry_reminder_scan_minutes: 15,
    });
  });

  it.each([0, -1, 1.5])("refuses %s as either figure", (value) => {
    expect(() => membershipConfigSchema.parse(config({ prepaid_expiry_reminder_days: value }))).toThrow();
    expect(() => membershipConfigSchema.parse(config({ prepaid_expiry_reminder_scan_minutes: value }))).toThrow();
  });

  it("serves both figures from the tracked file through the getters", () => {
    const loaded = getMembershipConfig() as Record<string, unknown>;
    expect(getPrepaidExpiryReminderDays()).toBe(loaded.prepaid_expiry_reminder_days);
    expect(getPrepaidExpiryReminderScanMinutes()).toBe(loaded.prepaid_expiry_reminder_scan_minutes);
    expect(getPrepaidExpiryReminderDays()).toBe(5);
    expect(getPrepaidExpiryReminderScanMinutes()).toBe(60);
  });
});
