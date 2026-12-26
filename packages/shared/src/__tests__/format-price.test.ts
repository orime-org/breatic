// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { formatPrice } from "../format-price";
import { directionOf, INTERFACE_LOCALE_CODES } from "../i18n/interface-locales";

describe("formatPrice", () => {
  it("writes the amount and its currency the way each language does", () => {
    expect(formatPrice(1250, "usd", "en")).toBe("$12.50");
    expect(formatPrice(-1200, "usd", "de")).toBe("-12,00\u00a0$");
    expect(formatPrice(4900, "cny", "zh-CN")).toBe("¥49.00");
  });

  it.each([6540, -1200])("keeps the sign, the digits and the currency of %d together among right-to-left words", (cents) => {
    const price = formatPrice(cents, "usd", "ar");
    expect(price).toMatch(/^\u2066.*US\$\u2069$/);
    expect(price.replace(/[\u200e\u200f\u2066\u2069]/g, "")).toBe(cents < 0 ? "-12.00\u00a0US$" : "65.40\u00a0US$");
  });

  it("adds nothing to a price in a left-to-right language", () => {
    for (const locale of INTERFACE_LOCALE_CODES.filter((code) => directionOf(code) === "ltr")) {
      expect(formatPrice(-1200, "usd", locale), locale).not.toMatch(/[\u200e\u200f\u2066-\u2069]/);
    }
  });
});
