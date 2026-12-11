import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  test: {
    setupFiles: ["../../scripts/vitest-fast-check.mjs"],
    name: "unit",
    // A fresh fork per file: one shared process keeps every earlier file's
    // module copies after the registry reset, and its heap ran out (inner#2293).
    pool: "forks",
    maxWorkers: 1,
    isolate: true,
    globals: true,
    testTimeout: 15_000,
    include: ["src/**/*.test.ts"],
    exclude: ["src/**/*.integration.test.ts"],
  },
  resolve: {
    alias: { "@provider": resolve(__dirname, "src") },
  },
});
