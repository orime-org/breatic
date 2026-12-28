// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Only the Cloudflare entry and the Cloudflare platform code may load the
 * Cloudflare runtime (inner#2181 design 3.1; test spec CFG-12, layer `unit`).
 *
 * dependency-cruiser carries a rule that fails `pnpm lint:dependency-cruiser`
 * when any non-test file under `packages/ingest/src` other than `index.ts`,
 * `platform/cloudflare/**` and the class shells the rule lists (the Durable
 * Object, Container and Workflow classes) imports `@cloudflare/containers` or
 * a `cloudflare:*` module: shared code reaches storage, the outbox,
 * background tasks and error reporting only through `platform/types.ts`, so
 * another platform can load it in Node.
 *
 * Each case writes one probe source file at its place in a temporary tree, where no test that lists the sources
 * meets it, and runs dependency-cruiser with the repository's configuration over that file alone.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** The repository root. */
const ROOT = join(__dirname, "../../../..");
/** dependency-cruiser's command. */
const DEPCRUISE = join(ROOT, "node_modules/.bin/depcruise");

/**
 * Run dependency-cruiser with the repository's configuration over one probe file importing `specifier`.
 * @param dir - Where the probe goes, under this package's `src`.
 * @param specifier - What it imports.
 * @returns The exit status and the report.
 */
function cruiseProbe(dir: string, specifier: string): { status: number; output: string } {
  const tree = mkdtempSync(join(tmpdir(), "import-boundary-"));
  const probe = join("packages/ingest/src", dir, "probe.ts");
  mkdirSync(join(tree, "packages/ingest/src", dir), { recursive: true });
  writeFileSync(
    join(tree, probe),
    [
      "// Copyright (c) 2026 Orime, Inc.",
      "// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0",
      `import * as runtime from "${specifier}";`,
      "export const probe: unknown = runtime;",
      "",
    ].join("\n"),
  );
  try {
    execFileSync(DEPCRUISE, ["--config", join(ROOT, ".dependency-cruiser.cjs"), probe], { cwd: tree, encoding: "utf8", stdio: "pipe" });
    return { status: 0, output: "" };
  } catch (err) {
    const failed = err as { status?: number; stdout?: string; stderr?: string };
    return { status: failed.status ?? 1, output: `${failed.stdout ?? ""}${failed.stderr ?? ""}` };
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

describe("CFG-12: the Cloudflare runtime stays behind the Cloudflare entry", () => {
  it.each([["cloudflare:workers"], ["@cloudflare/containers"]])("a business file importing %s fails dependency-cruiser", (specifier) => {
    const { status, output } = cruiseProbe("jobs", specifier);
    expect(status).not.toBe(0);
    expect(output).toContain("ingest-cloudflare-runtime-behind-entry: packages/ingest/src/jobs/probe.ts");
  });

  it.each([["cloudflare:workers"], ["@cloudflare/containers"]])("a file under platform/cloudflare importing %s passes", (specifier) => {
    const { status, output } = cruiseProbe("platform/cloudflare", specifier);
    expect(output).toBe("");
    expect(status).toBe(0);
  }, 60_000);
});
