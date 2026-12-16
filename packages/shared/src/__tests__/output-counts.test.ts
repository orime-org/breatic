// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The result counts a canvas image, video, music or sound-effect generation may ask for in one task
 * (inner#2037): the panel, the submit schema, the estimate and the Agent's
 * proposal check all read this one list, so it is exported from the main entry.
 */

import { describe, expect, it } from "vitest";
import * as shared from "@shared/index.js";

describe("OUTPUT_COUNTS", () => {
  it("is exported from the main entry as exactly 1, 2 and 4, in that order", () => {
    expect((shared as Record<string, unknown>).OUTPUT_COUNTS).toEqual([1, 2, 4]);
  });
});

describe("a model's own result counts (inner#2370)", () => {
  const { outputCountsFor, outputCountFor, requestsFor } = shared;

  it("offers 1, 2 and 4 from 1 on a model making one result a request", () => {
    expect(outputCountsFor(undefined)).toEqual({ counts: [1, 2, 4], initial: 1, perRun: 1 });
    expect(outputCountsFor(1)).toEqual({ counts: [1, 2, 4], initial: 1, perRun: 1 });
  });

  it("offers only the multiples of what one request makes, from one request's worth", () => {
    expect(outputCountsFor(2)).toEqual({ counts: [2, 4], initial: 2, perRun: 2 });
  });

  it("reads a held count the model does not offer, or none, as the model's starting count", () => {
    expect(outputCountFor(1, 2)).toBe(2);
    expect(outputCountFor(undefined, 2)).toBe(2);
    expect(outputCountFor("4", 2)).toBe(2);
    expect(outputCountFor(4, 2)).toBe(4);
    expect(outputCountFor(2, undefined)).toBe(2);
    expect(outputCountFor(3, undefined)).toBe(1);
  });

  it("sends one request per what one request makes", () => {
    expect(requestsFor(4, 2)).toBe(2);
    expect(requestsFor(2, 2)).toBe(1);
    expect(requestsFor(4, undefined)).toBe(4);
    expect(requestsFor(1, undefined)).toBe(1);
  });
});
