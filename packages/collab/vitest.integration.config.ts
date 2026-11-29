// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The suites that hold a real server open for real seconds.
 *
 * They are separated from `vitest.config.ts` because of what they cost the
 * rest of the repo, not because of what they need: `pnpm test` runs every
 * package at once, and a suite that keeps a server alive for a minute decides
 * the timeouts of every other package running beside it. Two of those have
 * already gone red that way while passing on their own.
 *
 * Each suite starts its own Hocuspocus on port 0 and talks to it over
 * loopback. The ones that persist documents or run two instances also need
 * Postgres and Redis, which the shared container setup in
 * `@breatic/integration-tests` starts once for the whole run — so this config
 * needs Docker.
 */

import type {} from "@breatic/integration-tests/provided-context";
import { defineConfig } from "vitest/config";

import base from "./vitest.config.js";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    // The base's projects list the unit files; this suite is one set of
    // files of its own.
    projects: undefined,
    include: ["src/**/*.integration.test.ts"],
    globalSetup: ["@breatic/integration-tests/containers"],
    // collab's own login and the queue guard come after the shared env (inner#2043).
    setupFiles: [
      "../../scripts/vitest-file-isolation.mjs",
      "@breatic/integration-tests/env",
      "./src/__tests__/helpers/collab-account-setup.ts",
      "@breatic/integration-tests/loopback-listen",
    ],
    exclude: [],
    // Everything else — the path alias, one process for the whole package —
    // comes from the base, so an alias added there reaches both suites.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
