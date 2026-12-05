// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // A fresh fork per file: one shared process keeps every earlier file's
    // module copies after the registry reset, and its heap ran out (inner#2293).
    pool: "forks",
    maxWorkers: 1,
    isolate: true,
    setupFiles: ["./vitest.setup.ts"],
  },
});
