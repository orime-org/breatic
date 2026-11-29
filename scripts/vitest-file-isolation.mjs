// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Setup file for every vitest config that runs a package's files in one
 * process (`pool: 'forks'`, `maxWorkers: 1`, `isolate: false`).
 *
 * vitest 3 did this with `poolOptions.forks.singleFork`, which kept one process
 * and still reset the module registry before each file. vitest 4 removed the
 * option: one shared process now means `isolate: false`, and a file then sees
 * every module the files before it evaluated, including modules evaluated
 * against another file's `vi.mock`. The migration guide's answer is to reset
 * the registry from a setup file (https://v4.vitest.dev/guide/migration).
 *
 * The reset runs after a file's tests rather than before them: a `beforeAll`
 * reset would run after the file's static imports, so a test's own
 * `await import(...)` would get a second copy of a module the file already
 * holds. Registered first among a config's setup files, so under vitest's
 * default `stack` hook order it is the last `afterAll` to run.
 */

import { afterAll, vi } from 'vitest';

afterAll(() => {
  vi.resetModules();
});
