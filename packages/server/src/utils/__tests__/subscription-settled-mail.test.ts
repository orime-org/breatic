// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { loadLocales, runWithLocale } from "@breatic/core";
import { membershipSubscriptionSettledProjection, t, type MembershipSubscriptionSettledNotice } from "@breatic/shared";
import { buildSubscriptionSettledMail } from "../notification-mail.js";

loadLocales();
const notice: MembershipSubscriptionSettledNotice = {
  version: 1, fromStoredTier: "pro", toStoredTier: "base", asOf: "2026-11-30T04:00:00.000Z",
  subscriptionSituation: "none", effectiveTier: "team", survivingSources: [{ kind: "manual", tier: "team", expiresAt: "2099-01-01T00:00:00.000Z" }],
};

/** The Team tier's name in each language, as the catalogs name membership tiers (inner#2384). */
const TEAM: Record<string, string> = { en: "Team", "zh-CN": "团队版", "zh-TW": "團隊版", ja: "チーム", ko: "팀" };

describe("subscription settlement mail uses the bell event", () => {
  it.each(["en", "zh-CN", "zh-TW", "ja", "ko"])("renders the same fact projection in %s", async (locale) => {
    const expected = runWithLocale(locale, () => membershipSubscriptionSettledProjection(notice, t, (at) => `${new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`));
    const mail = await buildSubscriptionSettledMail({ locale, recipientEmail: "recipient@example.test", notice });
    expect(mail.to).toBe("recipient@example.test");
    expect(mail.subject).toBe(`Breatic - ${expected.title}`);
    expect(mail.text).toContain(expected.title);
    for (const line of expected.body) expect(mail.text).toContain(line);
    expect(mail.text).toContain(expected.body.join(" "));
    expect(mail.text).toContain(TEAM[locale]);
    expect(mail.text).toContain("2099");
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
