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
