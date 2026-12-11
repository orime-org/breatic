// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { isIgnoredRejection } from "@core/infra/ignored-rejection.js";

describe("isIgnoredRejection", () => {
  it("lets the two rejections a stopped AI SDK stream leaves pass", () => {
    expect(isIgnoredRejection(Object.assign(new Error("aborted"), { name: "AbortError" }))).toBe(true);
    expect(isIgnoredRejection(Object.assign(new Error("no output"), { name: "AI_NoOutputGeneratedError" }))).toBe(true);
  });

  it("treats every other rejection as a crash", () => {
    expect(isIgnoredRejection(new Error("boom"))).toBe(false);
    expect(isIgnoredRejection("AbortError")).toBe(false);
    expect(isIgnoredRejection(null)).toBe(false);
  });
});
