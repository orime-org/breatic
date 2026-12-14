// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * KS-09 (inner#2181 design 4.2, "视频呈现照旧经 blockConcurrencyWhile"; test
 * spec section 3): on Cloudflare the video presentation's transitions stay
 * inside the Durable Object's `blockConcurrencyWhile` gate. The presentation
 * store is constructed with that gate as its serial section
 * (`media-container.ts`); the existing video presentation cases keep proving
 * the behaviour, and this one fails if a refactor builds the store without the
 * gate.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const MEDIA_CONTAINER = readFileSync(join(__dirname, "../../media-container.ts"), "utf8");

describe("KS-09: the Cloudflare video presentation keeps its serial gate", () => {
  it("builds the presentation store with the Durable Object's blockConcurrencyWhile as its gate", () => {
    const construction = /new VideoPresentationStore\(([\s\S]*?)\);/.exec(MEDIA_CONTAINER);
    expect(construction).not.toBeNull();
    expect(construction![1]).toContain("blockConcurrencyWhile");
  });
});
