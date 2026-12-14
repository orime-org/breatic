// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Vitest global setup for @breatic/worker.
 *
 * The worker's entry injects validated config via `initCore()`; in tests
 * there is no entry, so this file runs `initCore(process.env)` once, as
 * core's and domain's setups do. Library code the handlers call reads the
 * deployment's configuration (the mini-tool loader answers the
 * `CLOUD_PROVIDER`'s prices and classes, inner#2181). A test that needs a
 * specific env var calls initCore again; the later call replaces this one.
 * It loads no `.env`, so a local run sees what CI sees.
 */

import { initCore } from "@breatic/core";

process.env.DATABASE_URL ??= "postgres://localhost:5432/breatic_test";
initCore(process.env);
