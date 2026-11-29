// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomBytes } from "node:crypto";
import { BASE64URL_32_BYTES, clearRegisteredSecrets, redactText } from "@breatic/shared";
import { afterEach, describe, expect, it } from "vitest";
import { registerHandoffCode, registerLegacyToken } from "@core/secrets/recent-secret-registry.js";

describe("registerHandoffCode", () => {
  afterEach(() => clearRegisteredSecrets());

  it("keeps a desktop handoff code out of any text once registered", () => {
    const code = randomBytes(32).toString("base64url");
    expect(BASE64URL_32_BYTES.test(code)).toBe(true);
    registerHandoffCode(code);
    expect(redactText(`ai.breatic.app://signed-in?code=${code}&state=x`)).not.toContain(code);
  });
});

describe("registerLegacyToken", () => {
  afterEach(() => clearRegisteredSecrets());

  it("keeps a token issued before the prefixed format out of any text once registered", () => {
    const session = "3f2a9c1e-7b4d-4e8a-9c2f-1d5e6a7b8c9d";
    const share = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";
    registerLegacyToken(session);
    registerLegacyToken(share);
    expect(redactText(`Cookie: breatic_session=${session}`)).not.toContain(session);
    expect(redactText(`GET /decision?token=${share}`)).not.toContain(share);
  });
});

describe("registering again after the shared registry was cleared", () => {
  afterEach(() => clearRegisteredSecrets());

  it("registers the value once more", () => {
    const code = randomBytes(32).toString("base64url");
    registerHandoffCode(code);
    clearRegisteredSecrets();
    registerHandoffCode(code);
    expect(redactText(`code=${code}`)).not.toContain(code);
  });
});
