// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a media run is held for (inner#1953) is domain's (`media-run-keys.test.ts` there); the server answers a balance
 * refusal of it with the sentence every run's admission answers with.
 */

import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ heldFor: vi.fn(), explain: vi.fn() }));
vi.mock("@breatic/domain", () => ({ creditsToHold: h.heldFor }));
vi.mock("@server/modules/credit/credit-precheck.service.js", () => ({ explainHoldRefusal: h.explain }));

import { creditsToHold } from "@server/modules/task/run-keys.js";

describe("creditsToHold", () => {
  it("answers what domain holds", async () => {
    h.heldFor.mockResolvedValueOnce(7);
    expect(await creditsToHold(null, "p", "u", async () => 7)).toBe(7);
  });

  it("explains a refusal before it reaches the caller", async () => {
    const refusal = new Error("held refused");
    const sentence = new Error("402 sentence");
    h.heldFor.mockRejectedValueOnce(refusal);
    h.explain.mockResolvedValueOnce(sentence);
    await expect(creditsToHold(null, "p", "u", async () => 7)).rejects.toBe(sentence);
    expect(h.explain).toHaveBeenCalledWith(refusal);
  });
});
