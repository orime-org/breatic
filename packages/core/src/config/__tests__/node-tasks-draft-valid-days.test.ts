// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How long a Seedance 2.5 draft can still be finished (inner#2410, design 5.2): `draft_valid_days` in
 * `config/node-tasks.yaml`, 14 days, the value the server's admission of a final and the node's badge both read.
 */

import { describe, expect, it } from "vitest";

import { getNodeTaskConfig } from "@core/config/node-tasks.js";

describe("draft_valid_days", () => {
  it("reads 14 days from config/node-tasks.yaml", () => {
    expect((getNodeTaskConfig() as Record<string, unknown>).draft_valid_days).toBe(14);
  });
});
