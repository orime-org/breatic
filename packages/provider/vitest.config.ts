import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  test: {
    name: "unit",
    pool: "forks",
    maxWorkers: 1,
    isolate: false,
    setupFiles: ["../../scripts/vitest-file-isolation.mjs"],
    globals: true,
    testTimeout: 15_000,
    include: ["src/**/*.test.ts"],
    exclude: ["src/**/*.integration.test.ts"],
  },
  resolve: {
    alias: { "@provider": resolve(__dirname, "src") },
  },
});
