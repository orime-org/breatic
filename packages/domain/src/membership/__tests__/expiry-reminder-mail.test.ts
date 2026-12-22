// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The prepaid expiry reminder mail (inner#2158 §13, PD-33): its subject names the tier and how many
 * days are left, its body says when the term ends, that a prepaid term is never charged again by itself, that
 * renewing on the membership page extends from the current end, and offers the way to renew. The other
 * languages have their own wording, so they are only held to rendering real copy rather than catalog keys.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { loadLocales } from "@breatic/core";
import { buildMembershipExpiringMail } from "@domain/membership/expiry-reminder.service.js";
import { INTERFACE_LOCALE_CODES } from "@breatic/shared";

const INPUT = { recipientEmail: "recipient@example.test", tier: "pro" as const, periodEnd: "2027-01-15T12:00:00.000Z", daysLeft: 5 };

beforeAll(() => {
  loadLocales();
});

describe("buildMembershipExpiringMail (PD-33)", () => {
  it("writes the zh-CN reminder", async () => {
    const mail = await buildMembershipExpiringMail({ ...INPUT, locale: "zh-CN" });

    expect(mail.to).toBe("recipient@example.test");
    expect(mail.subject).toContain("你的 Breatic 专业版会员 5 天后到期");
    expect(mail.text).toContain(`你的专业版会员将于 ${new Date(INPUT.periodEnd).toLocaleString("zh-CN", { timeZone: "UTC" })} UTC 到期`);
    expect(mail.text).toContain("会员是一次性购买，到期不会自动扣费。");
    expect(mail.text).toContain("需要继续使用，请在会员页续费，新的会员期从原到期日起顺延。");
    expect(mail.text).toContain("去续费");
    expect(mail.html).toContain("去续费");
  });

  it("names the tier the term is for", async () => {
    const mail = await buildMembershipExpiringMail({ ...INPUT, tier: "team", locale: "zh-CN" });
    expect(mail.subject).toContain("团队版");
    expect(mail.text).toContain(`你的团队版会员将于 ${new Date(INPUT.periodEnd).toLocaleString("zh-CN", { timeZone: "UTC" })} UTC 到期`);
  });

  it.each(INTERFACE_LOCALE_CODES.filter((code) => code !== "zh-CN"))("renders real %s copy, no catalog key", async (locale) => {
    const mail = await buildMembershipExpiringMail({ ...INPUT, locale });
    expect(mail.subject).not.toMatch(/server\.mail\./);
    expect(mail.text).not.toMatch(/server\.mail\./);
    expect(mail.text).toContain(`${new Date(INPUT.periodEnd).toLocaleString(locale, { timeZone: "UTC" })} UTC`);
    expect(mail.text).not.toContain("你的专业版会员");
  });
});
