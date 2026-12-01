// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import { MEMBERSHIP_TIERS, SUBSCRIPTION_SITUATIONS } from "@shared/types/membership.js";

const instant = z.string().datetime({ offset: true });
const source = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manual"), tier: z.enum(["pro", "team"]), expiresAt: instant }).strict(),
  z.object({ kind: z.literal("subscription"), tier: z.enum(MEMBERSHIP_TIERS), expiresAt: instant.nullable() }).strict(),
  z.object({ kind: z.literal("enterprise"), tier: z.literal("enterprise"), expiresAt: instant }).strict(),
  z.object({ kind: z.literal("self_hosted"), tier: z.literal("self_hosted"), expiresAt: z.null() }).strict(),
]);

export const membershipSubscriptionSettledSchema = z.object({
  version: z.literal(1),
  fromStoredTier: z.enum(["pro", "team"]),
  toStoredTier: z.literal("base"),
  asOf: instant,
  subscriptionSituation: z.enum(SUBSCRIPTION_SITUATIONS),
  effectiveTier: z.enum(MEMBERSHIP_TIERS),
  survivingSources: z.array(source).max(4),
}).strict().superRefine((notice, ctx) => {
  const kinds = notice.survivingSources.map((item) => item.kind);
  if (new Set(kinds).size !== kinds.length) ctx.addIssue({ code: "custom", path: ["survivingSources"], message: "Duplicate membership source" });
  for (const [index, item] of notice.survivingSources.entries()) {
    if ((item.kind === "manual" || item.kind === "enterprise") && Date.parse(item.expiresAt) <= Date.parse(notice.asOf)) {
      ctx.addIssue({ code: "custom", path: ["survivingSources", index, "expiresAt"], message: "Inactive membership source" });
    }
  }
});
export type MembershipSubscriptionSettledNotice = z.infer<typeof membershipSubscriptionSettledSchema>;

/** Catalog messages shared by the bell and the recipient's mail. */
export interface MembershipSettlementProjection {
  title: string;
  body: string[];
}

/**
 * Project the recorded subscription settlement into localized factual text.
 * @param notice - The already validated immutable event.
 * @param translate - The current channel's locale-scoped translator.
 * @param formatInstant - The channel's explicit time presentation.
 * @returns The same factual title and body on both channels.
 * @throws {Error} When the event or locale data is invalid.
 */
export function membershipSubscriptionSettledProjection(notice: MembershipSubscriptionSettledNotice, translate: (key: string, params?: Record<string, string | number | Date>) => string, formatInstant: (instant: string) => string): MembershipSettlementProjection {
  const body = [
    translate(`notifications.subscriptionSettled.situation.${notice.subscriptionSituation}`),
    translate("notifications.subscriptionSettled.effective", { asOf: formatInstant(notice.asOf), tier: translate(`membership.tier.${notice.effectiveTier}`) }),
  ];
  for (const item of notice.survivingSources) {
    const tier = translate(`membership.tier.${item.tier}`);
    const key = `notifications.subscriptionSettled.source.${item.kind}${item.kind === "subscription" && item.expiresAt !== null ? "Until" : ""}`;
    body.push(translate(key, item.expiresAt === null ? { tier } : { tier, expiresAt: formatInstant(item.expiresAt) }));
  }
  return { title: translate("notifications.subscriptionSettled.title"), body };
}
