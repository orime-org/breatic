// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Membership quota configuration loader.
 *
 * Reads `config/membership.yaml`: which tier a new account lands in, and the
 * seven ceilings each of the four configured tiers carries.
 *
 * Enterprise ceilings are negotiated per account and stored alongside their
 * validity in enterprise_memberships. Membership lookups resolve that record
 * and ordinary subscription facts together. This loader accepts only the four
 * ConfiguredMembershipTier values whose limits belong in the YAML file.
 *
 * Lives in core rather than beside the other business limits in server,
 * because all three services read it: server enforces the ceilings checked
 * when work is asked for (storage among them since #89), collab enforces the
 * concurrency one, and worker enforces the running-task limit when it picks a
 * task up (inner#1968). Collab may not import server.
 *
 * Unlike the sibling loaders in this directory, **no quota has a default**.
 * The two prepaid expiry reminder figures are the exception: they decide when
 * a reminder goes out, not what anybody may do (inner#2158). A
 * quota that silently falls back to a number we invented would leave the
 * operator believing the value they wrote in the file is the one being
 * enforced; a loud failure will not.
 *
 * Nothing reads this file at boot, so that failure lands on the first caller
 * that needs it — a registration, or a quota check. What keeps a broken file
 * out of production is CI: the config test loads this very file and asserts
 * its contents, and config/ is copied into the image, so a change to it goes
 * through CI by construction. Warming every lazily loaded config at startup
 * is worth doing for self-hosted installs, which edit their own copy outside
 * our CI, but it belongs in one mechanism covering all of them rather than a
 * block bolted onto this one.
 */

import { z } from "zod";
import {
  CONFIGURED_MEMBERSHIP_TIERS,
  DEFAULT_PREPAID_EXPIRY_REMINDER_DAYS,
  tierLimitsSchema,
  type ConfiguredMembershipTier,
  type MembershipLimits,
} from "@breatic/shared";
import type { SituationClock } from "@core/auth/subscription-state.js";
import { readConfigYaml } from "@core/config/read-config-yaml.js";

// The shape of one tier's ceilings moved to `@breatic/shared` when the
// membership panel gave web a reason to render it (#90). What stays here is
// the loader: reading a file, and the tiers that file is required to carry.
export type { MembershipLimits };

/** Schema for `config/membership.yaml`. */
export const membershipConfigSchema = z.object({
  /**
   * Which tier a newly registered account lands in.
   *
   * This one field is what makes a deployment ours or somebody else's: we
   * ship `base` and let people pay their way up; a self-hosted install ships
   * `self_hosted` and fills that tier's numbers itself. No separate
   * "self-hosted mode" switch exists, because this field already says it.
   *
   * It is applied at registration, in `createUser`. The column's own default
   * (`base`) exists for the rows the migration found already there, and is
   * not a fallback for new accounts — leaving it to do that job is what makes
   * this field inert, which is exactly the state Gate 2 caught.
   *
   * `enterprise` is not among the accepted values. A deployment that named it
   * here would put every new account on a tier with no ceilings to read, so
   * every quota check would throw; refusing it while loading the file says so
   * once, at the point somebody can still fix it.
   */
  default_tier: z.enum(CONFIGURED_MEMBERSHIP_TIERS),
  tiers: z.object({
    base: tierLimitsSchema,
    pro: tierLimitsSchema,
    team: tierLimitsSchema,
    self_hosted: tierLimitsSchema,
  }),
  /**
   * How long a stored subscription may sit past its paid period before its
   * tier stops being honoured.
   *
   * A subscription that is really renewing has its period pushed forward by
   * Stripe, so a row still marked live long after its period ended means we
   * missed the event that ended it. Fourteen days is Stripe's own Smart
   * Retries window: within it, a `past_due` subscription is one Stripe is
   * still collecting for, and taking the tier away would punish somebody
   * whose card is about to go through.
   *
   * It lives in this file because it decides which tier an account is on,
   * and every service that reads a tier (collab sizing a document's editor
   * seats among them) has this file (inner#1636).
   */
  stale_after_days: z.number().int().positive(),
  /**
   * How many days before a prepaid term ends its user is reminded, once per
   * end date (inner#2158 §13).
   */
  prepaid_expiry_reminder_days: z.number().int().positive().default(DEFAULT_PREPAID_EXPIRY_REMINDER_DAYS),
  /** How often, in minutes, the worker looks for prepaid terms to remind (inner#2158 §21). */
  prepaid_expiry_reminder_scan_minutes: z.number().int().positive().default(60),
});

/** Validated membership configuration. */
export type MembershipConfig = z.infer<typeof membershipConfigSchema>;

let _cached: Readonly<MembershipConfig> | null = null;

/**
 * Load the membership configuration from YAML.
 *
 * Memoized, and read lazily: the first caller pays for the read and is the
 * one that sees a parse error. No service entry loads it at boot.
 * @returns Frozen, validated config
 * @throws {z.ZodError} if any tier is missing a field, or a value is negative
 *   or fractional
 * @throws {Error} if `config/membership.yaml` cannot be read
 */
export function getMembershipConfig(): Readonly<MembershipConfig> {
  if (_cached) return _cached;

  _cached = Object.freeze(membershipConfigSchema.parse(readConfigYaml("membership")));
  return _cached;
}

/**
 * The seven ceilings for one tier.
 * @param tier - The membership tier to look up
 * @returns That tier's limits
 * @throws {z.ZodError} if the config file is malformed (first call only)
 * @throws {Error} if `config/membership.yaml` cannot be read (first call only)
 */
export function getMembershipLimits(
  tier: ConfiguredMembershipTier,
): MembershipLimits {
  return getMembershipConfig().tiers[tier];
}

/**
 * The tier a newly registered account lands in for this deployment.
 * @returns The configured default tier
 * @throws {z.ZodError} if the config file is malformed (first call only)
 * @throws {Error} if `config/membership.yaml` cannot be read (first call only)
 */
export function getDefaultMembershipTier(): ConfiguredMembershipTier {
  return getMembershipConfig().default_tier;
}

/**
 * How long a subscription may sit past its paid period before its tier stops
 * being honoured.
 * @returns That window in days.
 * @throws {z.ZodError} if the config file is malformed (first call only)
 * @throws {Error} if `config/membership.yaml` cannot be read (first call only)
 */
export function getSubscriptionStaleAfterDays(): number {
  return getMembershipConfig().stale_after_days;
}

/**
 * How many days before a prepaid term ends its user is reminded once
 * (inner#2158); `prepaid_expiry_reminder_days`, 5 when the file leaves it out.
 * @returns The window in days.
 * @throws {z.ZodError} if the config file is malformed (first call only)
 * @throws {Error} if `config/membership.yaml` cannot be read (first call only)
 */
export function getPrepaidExpiryReminderDays(): number {
  return getMembershipConfig().prepaid_expiry_reminder_days;
}

/**
 * How often the prepaid expiry reminder scan runs (inner#2158);
 * `prepaid_expiry_reminder_scan_minutes`, 60 when the file leaves it out.
 * @returns The interval in minutes.
 * @throws {z.ZodError} if the config file is malformed (first call only)
 * @throws {Error} if `config/membership.yaml` cannot be read (first call only)
 */
export function getPrepaidExpiryReminderScanMinutes(): number {
  return getMembershipConfig().prepaid_expiry_reminder_scan_minutes;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * The clock every reading of an account's subscriptions is taken against.
 *
 * The renewal window comes from `config/membership.yaml`, read when a
 * reading first asks for it, which only a row with a period end does.
 * @param now - The moment to read at.
 * @returns That moment with the configured renewal window.
 */
export function subscriptionClock(now: Date = new Date()): SituationClock {
  return {
    now,
    get staleAfterMs(): number {
      return getSubscriptionStaleAfterDays() * MS_PER_DAY;
    },
  };
}
