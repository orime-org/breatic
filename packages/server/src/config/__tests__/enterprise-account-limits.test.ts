// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { limitsConfigSchema } from "../limits.js";

describe("enterprise account list limits", () => {
  it("supplies the agreed page and internal scan defaults", () => {
    const result = limitsConfigSchema.parse({}) as Record<string, unknown>;
    expect({
      pageDefault: result.enterprise_account_page_default,
      pageMax: result.enterprise_account_page_max,
      scanBatch: result.enterprise_account_scan_batch,
    }).toEqual({ pageDefault: 25, pageMax: 100, scanBatch: 100 });
  });

  it.each([
    "enterprise_account_page_default",
    "enterprise_account_page_max",
    "enterprise_account_scan_batch",
  ])("requires a positive safe integer for %s", (key) => {
    for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(limitsConfigSchema.safeParse({ [key]: value }).success).toBe(false);
    }
  });

  it("keeps the default page size within the configured maximum", () => {
    expect(limitsConfigSchema.safeParse({ enterprise_account_page_default: 26, enterprise_account_page_max: 25 }).success).toBe(false);
    expect(limitsConfigSchema.safeParse({ enterprise_account_page_default: 25, enterprise_account_page_max: 25 }).success).toBe(true);
  });
});
