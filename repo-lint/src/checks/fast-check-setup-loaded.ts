// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import type { Check, CheckContext, Finding } from "#repo-lint/check";

/**
 * Every vitest config of a package that uses fast-check loads the shared
 * `scripts/vitest-fast-check.mjs` setup (inner#2321).
 *
 * That setup makes a property stop at its first failure on CI. Without it a
 * failing property spends the rest of the test's timeout shrinking the
 * counterexample, and the run reports a timeout instead of the error; the
 * setup only works in a config that loads it, and a package or config added
 * later would otherwise go without it unnoticed.
 */

/** The shared setup, at the repository root. */
const SETUP = "scripts/vitest-fast-check.mjs";

/** A vitest config anywhere inside a package: `vitest.config.ts`, `vitest.integration.config.mts`. */
const VITEST_CONFIG = /(^|\/)vitest(\.[a-z-]+)?\.config\.(ts|mts|cts|js|mjs|cjs)$/;

/**
 * Whether a config gets the setup without naming it: it spreads a base config's `test` without replacing
 * `setupFiles` (the base is checked on its own), or it only lists other config files as projects (each listed file is
 * checked on its own).
 * @param text The config's contents.
 * @returns True when the config inherits the setup from configs this check also reads.
 */
function inheritsSetup(text: string): boolean {
  const spreadsBase = /\.\.\.\w+\.test\b/.test(text) && !/setupFiles\s*:/.test(text);
  const listsProjectFiles = /projects\s*:\s*\[\s*(["'][^"']+["']\s*,?\s*)+\]/.test(text) && !/setupFiles\s*:/.test(text);
  return spreadsBase || listsProjectFiles;
}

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
      const text = context.read(config);
      if (text.includes(SETUP) || inheritsSetup(text)) continue;
      findings.push({
        file: config,
        message:
          `This package uses fast-check, but this config does not load ${SETUP}. Add it to test.setupFiles as a ` +
          `path relative to the config (packages/<name>/ uses "../../${SETUP}"), so a failing property reports its ` +
          `error on CI instead of timing out while it shrinks.`,
      });
    }
    return findings;
  },
} satisfies Check;
