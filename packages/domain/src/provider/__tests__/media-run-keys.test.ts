// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What a media run is held for, whichever keys it carries (inner#1953). */

import { describe, expect, it } from "vitest";

import { creditsToHold } from "@domain/provider/media-run-keys.js";
import type { RunKeys } from "@domain/provider/run-keys.js";

const OURS = { keys: undefined, keyId: null, payerUserId: null } as unknown as RunKeys["media"];
const ACCOUNT = { keys: undefined, keyId: "row-1", payerUserId: "u-1" } as unknown as RunKeys["media"];

describe("creditsToHold", () => {
  it("holds the estimate when the run carries no keys at all", async () => {
    expect(await creditsToHold(null, async () => 7)).toBe(7);
    expect(await creditsToHold(undefined, async () => 7)).toBe(7);
  });

  it("holds the estimate on our keys", async () => {
    expect(await creditsToHold({ media: OURS, llm: null }, async () => 3)).toBe(3);
  });

  it("holds nothing on the payer's key, whatever key its language-model step goes out on", async () => {
    expect(await creditsToHold({ media: ACCOUNT, llm: null }, async () => 3)).toBeNull();
    expect(await creditsToHold({ media: ACCOUNT, llm: OURS }, async () => 3)).toBeNull();
  });
});
