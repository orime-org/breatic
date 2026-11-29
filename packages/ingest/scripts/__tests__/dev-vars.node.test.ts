// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { missingDevVars } from "../dev-vars.mjs";

const TEMPLATE = readFileSync(join(__dirname, "../../.dev.vars.template"), "utf8");

/** The names the template assigns, read independently of the module under test. */
const NAMES = TEMPLATE.split("\n").flatMap((line) => /^([A-Z0-9_]+)=/.exec(line)?.[1] ?? []);

/** A local file giving every name in `names` a dummy value. */
function filled(names: readonly string[]): string {
  return names.map((name) => `${name}=dummy-${name.toLowerCase()}`).join("\n") + "\n";
}

describe("missingDevVars", () => {
  it("reads the names the real template carries", () => {
    expect(NAMES).toEqual(["INGEST_SHARED_SECRET", "KEY_UNSEAL_PRIVATE_KEY"]);
  });

  it("finds nothing missing when every template name has a value", () => {
    expect(missingDevVars(TEMPLATE, filled(NAMES))).toEqual([]);
  });

  it("names a key an old copy lacks", () => {
    const local = filled(NAMES.filter((name) => name !== "INGEST_SHARED_SECRET"));
    expect(missingDevVars(TEMPLATE, local)).toEqual(["INGEST_SHARED_SECRET"]);
  });

  it("counts an empty or empty-quoted value as missing", () => {
    const local = "INGEST_SHARED_SECRET=\nKEY_UNSEAL_PRIVATE_KEY=\"\"\n";
    expect(missingDevVars(TEMPLATE, local)).toEqual(["INGEST_SHARED_SECRET", "KEY_UNSEAL_PRIVATE_KEY"]);
  });

  it("counts a commented-out line as missing", () => {
    const local = "KEY_UNSEAL_PRIVATE_KEY=dummy\n# INGEST_SHARED_SECRET=dummy\n";
    expect(missingDevVars(TEMPLATE, local)).toEqual(["INGEST_SHARED_SECRET"]);
  });

  it("names every template key, in order, when the local file does not exist", () => {
    expect(missingDevVars(TEMPLATE, null)).toEqual(NAMES);
  });

  it("accepts a local file that carries extra names", () => {
    expect(missingDevVars(TEMPLATE, filled([...NAMES, "EXTRA_NAME"]))).toEqual([]);
  });
});
