// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

// Test setup — load env vars

import { afterAll, vi } from "vitest";
import { initCore } from "@breatic/core";

// The server's entry runs initCore first; here this file stands in for it, as
// core's, domain's and worker's setups do. Library code the routes reach reads
// the deployment's configuration (the mini-tool loader answers the
// CLOUD_PROVIDER's prices and classes, inner#2181). A test that needs a
// specific env var calls initCore again; the later call replaces this one.
process.env.DATABASE_URL ??= "postgres://localhost:5432/breatic_test";
initCore(process.env);

// Stub the rate-limits loader globally with permissive windows —
// WHETHER a request is throttled is governed by the mocked
// `core.checkRateLimit` (see mock-core / auth.ratelimit.test), so this
// only supplies the `{max, windowSeconds}` numbers without a file read.
vi.mock("@server/config/rate-limits.js", () => ({
  getRateLimit: () => ({ max: 1000, windowSeconds: 60 }),
}));

// The run-once lease loader reads `config/idempotency.yaml` the same way; the
// lease length only matters to the Redis-backed integration suite.
vi.mock("@server/config/idempotency.js", () => ({
  getRunningLeaseMs: () => 30_000,
}));

// A file's stubbed globals end with the file. Every file in this package runs
// in one process, and a stub left standing reaches the next file as it imports
// its modules (in @breatic/web, a test that replaced `URL` with an object made
// the next file's `new URL(...)` at import time throw "URL is not a
// constructor").
afterAll(() => {
  vi.unstubAllGlobals();
});
