// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import type { Check, CheckContext, Finding } from "#repo-lint/check";

/**
 * Every vitest config of a package that uses fast-check loads the shared
 * `vitest.fast-check.ts` setup (inner#2321).
 *
 * That setup makes a property stop at its first failure on CI. Without it a
 * failing property spends the rest of the test's timeout shrinking the
 * counterexample, and the run reports a timeout instead of the error; the
 * setup only works in a config that loads it, and a package or config added
 * later would otherwise go without it unnoticed.
 */

/** The shared setup, at the repository root. */
const SETUP = "vitest.fast-check.ts";

/** A vitest config anywhere inside a package: `vitest.config.ts`, `vitest.integration.config.mts`. */
const VITEST_CONFIG = /(^|\/)vitest(\.[a-z-]+)?\.config\.(ts|mts|cts|js|mjs|cjs)$/;

/** A package manifest under `packages/`, at any depth. */
const MANIFEST = /^packages\/.+\/package\.json$/;

/**
 * Whether a manifest lists fast-check among its dependencies.
 * @param text The manifest's contents.
 * @returns True when any dependency field names fast-check.
 */
function usesFastCheck(text: string): boolean {
  const manifest = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
  return ["dependencies", "devDependencies", "optionalDependencies"].some((field) => manifest[field]?.["fast-check"] !== undefined);
}

export const fastCheckSetupLoaded = {
  name: "fast-check-setup-loaded",
  description: `Every vitest config of a package that uses fast-check loads ${SETUP}`,
  run(context: CheckContext): Finding[] {
    const findings: Finding[] = [];
    if (!context.exists(SETUP)) {
      findings.push({ file: SETUP, message: `${SETUP} is missing; every package that uses fast-check loads it from its vitest configs.` });
    }
    const packages = context
      .files((path) => MANIFEST.test(path) && !path.includes("/node_modules/"), "package manifests")
      .filter((path) => usesFastCheck(context.read(path)))
      .map((path) => path.slice(0, -"package.json".length));
    const configs = context.files((path) => VITEST_CONFIG.test(path) && !path.includes("/node_modules/"), "vitest configs");
    for (const config of configs) {
      if (!packages.some((dir) => config.startsWith(dir))) continue;
      if (context.read(config).includes(SETUP)) continue;
      findings.push({
        file: config,
        message:
          `This package uses fast-check, but this config does not load ${SETUP}. Add it to test.setupFiles ` +
          `(resolve(__dirname, "<path to the repository root>/${SETUP}")), so a failing property reports its ` +
          `error on CI instead of timing out while it shrinks.`,
      });
    }
    return findings;
  },
} satisfies Check;
