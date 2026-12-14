// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The page reader's service tests (inner#1664). They run on Node: the service
 * itself runs on Node in its own image, so neither workerd nor the media
 * container's project describes it.
 */

import { resolve } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

/**
 * The `--exclude` globs on the command line. vitest applies them to a run's
 * root config only, never to the projects below it, so this project adds them
 * to its own `exclude` (another edition's check excludes the
 * `*.public-edition.*` files this way, inner#2181).
 */
const CLI_EXCLUDE: string[] = process.argv.flatMap((arg, i, argv) =>
  arg === "--exclude" && argv[i + 1] !== undefined ? [argv[i + 1]!] : arg.startsWith("--exclude=") ? [arg.slice("--exclude=".length)] : [],
);


export default defineConfig({
  root: __dirname,
  test: {
    setupFiles: ["../../../scripts/vitest-fast-check.mjs"],
    name: "web-reader",
    include: ["src/**/__tests__/**/*.test.ts"],
    exclude: [...configDefaults.exclude, ...CLI_EXCLUDE],
    // On CI this runs beside the other packages' suites, where a case that
    // takes 200ms here (the first full-Unicode string generator fast-check
    // builds) has taken over five seconds; the package's other projects allow
    // the same.
    testTimeout: 30_000,
  },
  resolve: {
    alias: { "@shared": resolve(__dirname, "../../shared/src") },
  },
});
