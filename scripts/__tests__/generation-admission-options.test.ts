// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGenerationAdmissionOptions } from "../generation-admission-options.ts";

for (const action of ["pause", "resume"] as const) {
  test(`parses ${action} with its operator`, () => {
    assert.deepEqual(parseGenerationAdmissionOptions([action, "--operator", "release-v0059"]), { help: false, action, operator: "release-v0059" });
  });
}

test("parses status, which takes nothing", () => {
  assert.deepEqual(parseGenerationAdmissionOptions(["status"]), { help: false, action: "status" });
});

test("permits help", () => {
  assert.deepEqual(parseGenerationAdmissionOptions(["--help"]), { help: true });
});

for (const args of [[], ["open"], ["pause"], ["resume", "--operator"], ["pause", "--operator", "--x"], ["pause", "--by", "a"], ["status", "--operator", "a"]]) {
  test(`rejects ${JSON.stringify(args)}`, () => {
    assert.throws(() => parseGenerationAdmissionOptions(args));
  });
}
