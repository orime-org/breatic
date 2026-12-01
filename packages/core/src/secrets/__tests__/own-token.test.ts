// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { OWN_TOKEN_PREFIXES, redactText } from "@breatic/shared";
import { describe, expect, it } from "vitest";
import { mintOwnToken } from "@core/secrets/own-token.js";

describe("mintOwnToken", () => {
  it("starts every kind with its prefix and fits a 64-character column", () => {
    for (const kind of Object.keys(OWN_TOKEN_PREFIXES) as (keyof typeof OWN_TOKEN_PREFIXES)[]) {
      const token = mintOwnToken(kind);
      expect(token.startsWith(OWN_TOKEN_PREFIXES[kind])).toBe(true);
      expect(token.length).toBeLessThanOrEqual(64);
      expect(mintOwnToken(kind)).not.toBe(token);
    }
  });

  it("mints tokens the redactor always replaces", () => {
    for (let i = 0; i < 2000; i++) {
      const token = mintOwnToken("session");
      expect(redactText(`Cookie: breatic_session=${token}`)).not.toContain(token);
    }
  });
});
