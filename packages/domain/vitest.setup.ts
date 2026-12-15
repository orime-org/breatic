/**
 * Vitest global setup for @breatic/domain.
 *
 * Like @breatic/core, domain no longer reads `process.env` itself — the
 * application entry injects validated config via `initCore()`. In tests
 * there is no entry, so this file guarantees the two no-default required
 * vars are present and runs `initCore(process.env)` once, so library code
 * that reads the deployment's configuration (the mini-tool loader answers
 * the `CLOUD_PROVIDER`'s prices and classes, inner#2181) works in a test
 * that never names one. A test that needs a specific env var injects it and
 * calls initCore again in beforeAll; the later call replaces this one.
 * Unlike core's setup it loads no `.env`, so a local run sees what CI sees.
 *
 * The values only need to satisfy the schema (URL shape + non-empty);
 * these unit tests never open a real connection.
 *
 * Lives OUTSIDE `src/` on purpose: the `breatic/no-library-env-access` guard
 * (extended to domain) only scans `src/`, and this harness legitimately
 * reads/sets `process.env` while standing in for the app entry. tsup
 * builds from `src/index.ts`, so this is never bundled.
 */

import { afterAll, vi } from "vitest";
import { initCore } from "@breatic/core";

process.env.DATABASE_URL ??= "postgres://localhost:5432/breatic_test";
initCore(process.env);

// A file's stubbed globals end with the file. Every file in this package runs
// in one process, and a stub left standing reaches the next file as it imports
// its modules (in @breatic/web, a test that replaced `URL` with an object made
// the next file's `new URL(...)` at import time throw "URL is not a
// constructor").
afterAll(() => {
  vi.unstubAllGlobals();
});
