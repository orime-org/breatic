// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { configDefaults, defineConfig } from "vitest/config";
import { resolve } from "node:path";

// The `@domain` alias must match tsconfig's `@domain/*` path so vitest
// resolves the package-internal imports the source files use.
//
// The timeout is this package's own, not a copy of anyone else's: nothing
// here hashes a password or repeats a property, so a case that runs long
// is a case that is stuck, and the limit should say so quickly. The two
// packages that do pay for bcrypt raise theirs on measured grounds — see
// packages/core/vitest.config.ts.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "src/**/*.integration.test.ts"],
    // A fresh fork per file: one shared process keeps every earlier file's
    // module copies after the registry reset, and its heap ran out (inner#2293).
    pool: "forks",
    maxWorkers: 1,
    isolate: true,
    testTimeout: 15_000,
    setupFiles: ["../../scripts/vitest-fast-check.mjs", "./vitest.setup.ts"],
  },
  resolve: {
    alias: {
      "@domain": resolve(__dirname, "./src"),
    },
  },
});
