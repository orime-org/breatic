// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which content documents answer a sync confirmation (#1490 design §3.3): the ones whose unsynced edits the page
 * counts before it lets the user leave. A Motion Space's page writes nothing into its document: collab writes the
 * annotations, the only thing in it (inner#2291).
 */

import { describe, expect, it } from "vitest";

import { confirmsSync } from "../index.js";

describe("confirmsSync", () => {
  it.each(["canvas", "document"] as const)("answers a sync confirmation on a %s document", (kind) => {
    expect(confirmsSync(kind)).toBe(true);
  });

  it.each(["meta", "timeline", "3d", "web_animation"] as const)("answers none on a %s document", (kind) => {
    expect(confirmsSync(kind)).toBe(false);
  });
});
