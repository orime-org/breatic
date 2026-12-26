// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { loadLocales, runWithLocale } from "@breatic/core";
import { directionOf, INTERFACE_LOCALE_CODES, membershipSubscriptionSettledProjection, t, type MembershipSubscriptionSettledNotice } from "@breatic/shared";
import { buildSubscriptionSettledMail } from "../notification-mail.js";

loadLocales();
const notice: MembershipSubscriptionSettledNotice = {
  version: 1, fromStoredTier: "pro", toStoredTier: "base", asOf: "2026-11-30T04:00:00.000Z",
  subscriptionSituation: "none", effectiveTier: "team", survivingSources: [{ kind: "manual", tier: "team", expiresAt: "2099-01-01T00:00:00.000Z" }],
};

/**
 * A name as a mail in some language holds it: in one piece where the language
 * reads right to left (inner#2466), as it is elsewhere.
 * @param locale - The recipient's language.
 * @param name - The name.
 * @returns The name.
 */
function named(locale: string, name: string): string {
  return directionOf(locale) === "rtl" ? `\u2068${name}\u2069` : name;
}

describe("subscription settlement mail uses the bell event", () => {
  it.each(INTERFACE_LOCALE_CODES)("renders the same fact projection in %s", async (locale) => {
    const expected = runWithLocale(locale, () => membershipSubscriptionSettledProjection(notice, t, (at) => `${new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`));
    const mail = await buildSubscriptionSettledMail({ locale, recipientEmail: "recipient@example.test", notice });
    expect(mail.to).toBe("recipient@example.test");
    expect(mail.subject).toBe(`Breatic - ${named(locale, expected.title)}`);
    expect(mail.text).toContain(expected.title);
    for (const line of expected.body) expect(mail.text).toContain(line);
    expect(mail.text).toContain(expected.body.join(" "));
    expect(mail.text).toContain(runWithLocale(locale, () => t("membership.tier.team")));
    // The year in the language's own calendar: Thai counts it from the Buddha.
    expect(mail.text).toContain(new Intl.DateTimeFormat(locale, { year: "numeric", timeZone: "UTC" }).formatToParts(new Date("2099-01-01T00:00:00.000Z")).find((part) => part.type === "year")!.value);
    expect(mail.html).not.toContain('/decision?');
    expect(mail.text).not.toContain("notifications.subscriptionSettled");
  });

  it.each([
    { subscriptionSituation: "firstPaymentUnsettled" as const, expected: "首次付款尚未完成" },
    { subscriptionSituation: "unexpected" as const, expected: "订阅状态暂不可用" },
  ])("describes $subscriptionSituation and the actual base entitlement", async ({ subscriptionSituation, expected }) => {
    const mail = await buildSubscriptionSettledMail({ locale: "zh-CN", recipientEmail: "recipient@example.test", notice: { ...notice, subscriptionSituation, effectiveTier: "base", survivingSources: [] } });
    expect(mail.subject).toBe("Breatic - 订阅相关会员状态已更新");
    expect(mail.text).toContain(expected);
    // The Starter tier in the zh-CN catalog.
    expect(mail.text).toContain("入门版");
    expect(mail.text).not.toContain("会员已结束");
  });
});
