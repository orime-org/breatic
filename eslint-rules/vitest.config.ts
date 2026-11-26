// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // One process for this package instead of one per file — rationale and
    // measurements in packages/web/vitest.config.mts, where the effect was
    // largest.
    pool: "forks",
    maxWorkers: 1,
    isolate: false,
    setupFiles: ["../scripts/vitest-file-isolation.mjs", "./vitest.setup.ts"],
  },
});
