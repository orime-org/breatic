// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { defineConfig } from "playwright/test";

/**
 * End-to-end runs of the built client against a running breatic server.
 * Locally that is a running `pnpm dev` at BREATIC_E2E_SERVER (http://localhost:8100 when unset). In CI,
 * as the web consent suite does, the server and collab start from their builds
 * and the web app from a build served by `vite preview`, whose proxy sends
 * `/api` and `/ws` to them.
 */
export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  workers: 1,
  reporter: "list",
  forbidOnly: !!process.env.CI,
  webServer: process.env.CI
    ? [
        {
          command: "node packages/server/dist/index.js",
          cwd: "../..",
          url: `http://localhost:${process.env.SERVER_HEALTH_PORT ?? "3001"}/healthz`,
          timeout: 120_000,
        },
        {
          command: "node packages/collab/dist/index.js",
          cwd: "../..",
          url: `http://localhost:${process.env.COLLAB_HEALTH_PORT ?? "1235"}/healthz`,
          timeout: 120_000,
        },
        {
          command: "pnpm exec vite build && pnpm exec vite preview --port 8100 --strictPort",
          cwd: "../web",
          url: "http://localhost:8100/login",
          timeout: 300_000,
          // Source maps are uploaded only from release builds.
          env: { ...process.env, VITE_SENTRY_AUTH_TOKEN: "", BROWSER: "none" },
        },
      ]
    : undefined,
});
