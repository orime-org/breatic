// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomBytes } from "node:crypto";
import { BASE64URL_32_BYTES, clearRegisteredSecrets, redactText } from "@breatic/shared";
import { afterEach, describe, expect, it } from "vitest";
import { registerHandoffCode } from "@core/secrets/recent-secret-registry.js";

describe("registerHandoffCode", () => {
  afterEach(() => clearRegisteredSecrets());

  it("keeps a desktop handoff code out of any text once registered", () => {
    const code = randomBytes(32).toString("base64url");
    expect(BASE64URL_32_BYTES.test(code)).toBe(true);
    registerHandoffCode(code);
    expect(redactText(`ai.breatic.app://signed-in?code=${code}&state=x`)).not.toContain(code);
  });
});
