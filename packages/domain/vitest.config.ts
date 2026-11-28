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
    // One process for this package instead of one per file — rationale and
    // measurements in packages/web/vitest.config.mts, where the effect was
    // largest.
    pool: "forks",
    maxWorkers: 1,
    isolate: false,
    testTimeout: 15_000,
    setupFiles: ["../../scripts/vitest-file-isolation.mjs", "./vitest.setup.ts"],
  },
  resolve: {
    alias: {
      "@domain": resolve(__dirname, "./src"),
    },
  },
});
