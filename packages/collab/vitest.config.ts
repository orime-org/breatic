import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

// 15s rather than vitest's 5s default: under turbo's cross-package
// parallelism a test gets well under one core, and the 5s default was
// failing @breatic/server's bcrypt invariant that passes in ~0.5s alone
// (b35ae386). Raised everywhere so one package's contention does not
// decide another's limit.

export default defineConfig({
  test: {
    // A fresh fork per file: one shared process keeps every earlier file's
    // module copies after the registry reset, and its heap ran out (inner#2293).
    pool: "forks",
    maxWorkers: 1,
    isolate: true,
    setupFiles: ["../../scripts/vitest-fast-check.mjs", "@breatic/integration-tests/loopback-listen"],
    testTimeout: 15_000,
    // Integration suites are excluded here and run via
    // vitest.integration.config.ts. They hold a real server open for real
    // seconds — the ping-interval measurement waits out two 30s periods — and
    // `pnpm test` runs every package at once, so leaving them in makes every
    // other package's suite decide its timeouts on a busier machine.
    include: ["src/**/*.test.ts"],
    exclude: ["src/**/*.integration.test.ts"],
  },
  resolve: {
    alias: {
      "@collab": resolve(__dirname, "./src"),
    },
  },
});
