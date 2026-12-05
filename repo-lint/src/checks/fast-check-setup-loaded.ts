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
 * The config's code with its comments removed, so a path named only in a comment does not count; text inside quotes is
 * kept as it is, so a glob such as "src/**\/*.ts" is not read as a comment.
 * @param text The config's contents.
 * @returns The text without line and block comments.
 */
function withoutComments(text: string): string {
  let code = "";
  let quote: string | null = null;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quote !== null) {
      code += char;
      if (char === "\\") code += text[++at] ?? "";
      else if (char === quote) quote = null;
    } else if (char === "/" && text[at + 1] === "/") {
      while (at < text.length && text[at] !== "\n") at += 1;
      code += "\n";
    } else if (char === "/" && text[at + 1] === "*") {
      const close = text.indexOf("*/", at + 2);
      at = close === -1 ? text.length : close + 1;
    } else {
      if (char === '"' || char === "'" || char === "`") quote = char;
      code += char;
    }
  }
  return code;
}

/**
 * Every `test: { ... }` object in the code, braces matched.
 * @param code A config's code without comments.
 * @returns The text of each test object.
 */
function testBlocks(code: string): string[] {
  const blocks: string[] = [];
  for (const match of code.matchAll(/\btest\s*:\s*\{/g)) {
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let quote: string | null = null;
    for (let at = open; at < code.length; at += 1) {
      const char = code[at];
      if (quote !== null) {
        if (char === "\\") at += 1;
        else if (char === quote) quote = null;
      } else if (char === '"' || char === "'" || char === "`") quote = char;
      else if (char === "{") depth += 1;
      else if (char === "}" && --depth === 0) {
        blocks.push(code.slice(open, at + 1));
        break;
      }
    }
  }
  return blocks;
}

/**
 * Whether one test object runs the setup: it lists the setup in its setupFiles, or it has no setupFiles of its own and
 * either spreads a base config's `test` (the base is checked on its own) or only lists projects (each project's own
 * test object, or its own file, is checked on its own).
 * @param block The text of a test object.
 * @returns True when the tests this object runs load the setup.
 */
function blockLoadsSetup(block: string): boolean {
  const setupFiles = /setupFiles\s*:\s*\[([^\]]*)\]/.exec(block);
  if (setupFiles !== null) return setupFiles[1]?.includes(SETUP) === true;
  return /\bprojects\s*:/.test(block) || /\.\.\.\w+\.test\b/.test(block);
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
      const blocks = testBlocks(withoutComments(context.read(config)));
      if (blocks.length > 0 && blocks.every(blockLoadsSetup)) continue;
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
