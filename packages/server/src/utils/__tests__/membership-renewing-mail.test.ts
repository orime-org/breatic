// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The mail before an automatic membership charge (inner#1111): the tier, when it is charged, how much tax included,
 * how often, and how to cancel, with a button to the membership page.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { loadLocales, runWithLocale } from "@breatic/core";
import { INTERFACE_LOCALE_CODES, t } from "@breatic/shared";
import { buildMembershipRenewingMail } from "../notification-mail.js";

const CHARGE_AT = "2027-01-24T12:30:00.000Z";
const INPUT = {
  recipientEmail: "recipient@example.test",
  tier: "pro" as const,
  period: "month" as const,
  chargeAt: CHARGE_AT,
  amountCents: 2159,
  currency: "usd",
  daysLeft: 7,
};

beforeAll(() => {
  loadLocales();
});

describe("buildMembershipRenewingMail", () => {
  it("writes the monthly zh-CN reminder", async () => {
    const mail = await buildMembershipRenewingMail({ ...INPUT, locale: "zh-CN" });

    expect(mail.to).toBe("recipient@example.test");
    expect(mail.subject).toContain("你的 Breatic 专业版会员 7 天后自动续费");
    expect(mail.text).toContain(`你的专业版会员将于 2027年1月24日 12:30 UTC 自动续费，从你保存的付款方式扣 US$21.59（含税）。`);
    expect(mail.text).toContain("会员每月续费一次，直到你取消。");
    expect(mail.text).toContain("不想继续用，请在这之前到会员页面取消。取消后用到本期结束，不再扣费。");
    expect(mail.text).toContain("管理会员");
    // How to stop the charge is read before the button that leads there.
    for (const part of [mail.text, mail.html]) {
      expect(part.indexOf("不想继续用")).toBeGreaterThan(part.indexOf("会员每月续费一次"));
      expect(part.lastIndexOf("管理会员")).toBeGreaterThan(part.indexOf("不想继续用"));
    }
    expect(mail.text).toContain("/studio?panel=membership");
  });

  it("says a yearly membership renews every year", async () => {
    const mail = await buildMembershipRenewingMail({ ...INPUT, tier: "team", period: "year", daysLeft: 30, locale: "zh-CN" });
    expect(mail.subject).toContain("你的 Breatic 团队版会员 30 天后自动续费");
    expect(mail.text).toContain("会员每年续费一次，直到你取消。");
    expect(mail.text).not.toContain("每月");
  });

  it.each(INTERFACE_LOCALE_CODES.filter((code) => code !== "zh-CN"))("renders real %s copy with the date and the amount", async (locale) => {
    const mail = await buildMembershipRenewingMail({ ...INPUT, locale });
    expect(mail.subject).toContain("7");
    expect(mail.subject).not.toMatch(/server\.mail\./);
    expect(mail.text).not.toMatch(/server\.mail\./);
    expect(mail.text).toContain(`${new Date(CHARGE_AT).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`);
    expect(mail.text).toMatch(/21[.,]59/);
    expect(mail.text).not.toContain("你的专业版会员");
  });

  it.each(INTERFACE_LOCALE_CODES)("sets the two sentences of the body apart as %s does", async (locale) => {
    for (const period of ["month", "year"] as const) {
      const { text } = await buildMembershipRenewingMail({ ...INPUT, period, locale });
      const often = runWithLocale(locale, () => t(`server.mail.membership_renewing.every_${period}`)).trim();
      const before = text.charAt(text.indexOf(often) - 1);
      expect(before, period).toMatch(["zh-CN", "zh-TW", "ja"].includes(locale) ? /。/ : / /);
    }
  });
});
