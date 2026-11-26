// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Worker's own copies of model keys are deleted (#1532 design 4.8 "key",
 * 4.11, acceptance 15): `HARNESS_*`, `harness-keys.ts` and the template lines
 * asking for them go; the job carries its keys sealed, opened with
 * `PROVIDER_KEY_SEAL_SECRET`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("the Worker's own model keys", () => {
  it("are gone: harness-keys.ts no longer exists", () => {
    expect(existsSync(join(__dirname, "..", "harness-keys.ts"))).toBe(false);
  });

  it("are no longer asked for by the local and deployment templates, which ask for the seal secret instead", () => {
    const read = (name: string): string => readFileSync(join(__dirname, "../../..", name), "utf8");
    const devVars = read(".dev.vars.template");
    const wrangler = read("wrangler.toml.template");

    expect(devVars).not.toContain("HARNESS_");
    expect(wrangler).not.toContain("HARNESS_");
    expect(devVars).toContain("PROVIDER_KEY_SEAL_SECRET");
  });
});
