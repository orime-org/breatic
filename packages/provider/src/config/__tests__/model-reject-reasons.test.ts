// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model's own rejects are the model vendor's limits, read by whoever runs the model on any upstream (the gateway's
 * catalog is built from these files and shows each reason to callers who never see the upstream), so a model-level
 * reason never names a reseller the model is bound to.
 */

import { describe, expect, it } from "vitest";
import { shipped } from "@provider/config/__tests__/shipped.js";

interface ShippedModel { rejects?: { reason: string }[]; upstreams: { upstream: string }[] }

describe("model-level reject reasons", () => {
  it("name no reseller a media model is bound to", () => {
    const models = Object.entries(shipped().media.models as unknown as Record<string, ShippedModel>);
    const resellers = [...new Set(models.flatMap(([, m]) => m.upstreams.map((b) => b.upstream)))];
    expect(resellers.length).toBeGreaterThan(0);
    const named = models.flatMap(([model, m]) => (m.rejects ?? [])
      .filter((r) => resellers.some((u) => r.reason.toLowerCase().includes(u.toLowerCase())))
      .map((r) => `${model}: ${r.reason}`));
    expect(named).toEqual([]);
  });
});
