// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  test: {
    // A fresh fork per file: one shared process keeps every earlier file's
    // module copies after the registry reset, and its heap ran out (inner#2293).
    pool: "forks",
    maxWorkers: 1,
    isolate: true,
    testTimeout: 15_000,
    include: ["src/**/*.test.ts"],
  },
  // The build writes the brand in (tsup.config.ts); tests run as the official one.
  define: {
    __BRAND__: JSON.stringify({ id: "breatic", productName: "breatic", scheme: "ai.breatic.desktop", serverUrl: "", poweredBy: false, splashLogo: "brand-logo.svg", appImageEntryName: "breatic-appimage.desktop" }),
    __BUILD__: JSON.stringify({ sentryDsn: "", commit: "unknown" }),
  },
  resolve: {
    alias: {
      "@desktop": resolve(import.meta.dirname, "src"),
      "@locales": resolve(import.meta.dirname, "../../locales"),
    },
  },
});
