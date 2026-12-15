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
 * Each case writes one probe source file, runs dependency-cruiser with the
 * repository's configuration over that file alone, and deletes the probe.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/** The repository root. */
const ROOT = join(__dirname, "../../../..");
/** This package's sources. */
const SRC = join(ROOT, "packages/ingest/src");
/** dependency-cruiser's command. */
const DEPCRUISE = join(ROOT, "node_modules/.bin/depcruise");

/**
 * Run dependency-cruiser with the repository's configuration over one probe file importing `specifier`.
 * @param dir - Where the probe goes, under `src`.
 * @param specifier - What it imports.
 * @returns The exit status and the report.
 */
function cruiseProbe(dir: string, specifier: string): { status: number; output: string } {
  const createdDir = !existsSync(dir);
  if (createdDir) mkdirSync(dir, { recursive: true });
  const probe = join(dir, `cfg12-probe-${crypto.randomUUID()}.ts`);
  writeFileSync(
    probe,
    [
      "// Copyright (c) 2026 Orime, Inc.",
      "// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0",
      `import * as runtime from "${specifier}";`,
      "export const probe: unknown = runtime;",
      "",
    ].join("\n"),
  );
  try {
    execFileSync(DEPCRUISE, ["--config", ".dependency-cruiser.cjs", relative(ROOT, probe)], { cwd: ROOT, encoding: "utf8", stdio: "pipe" });
    return { status: 0, output: "" };
  } catch (err) {
    const failed = err as { status?: number; stdout?: string; stderr?: string };
    return { status: failed.status ?? 1, output: `${failed.stdout ?? ""}${failed.stderr ?? ""}` };
  } finally {
    rmSync(probe, { force: true });
    if (createdDir) rmSync(dir, { recursive: true, force: true });
  }
}

describe("CFG-12: the Cloudflare runtime stays behind the Cloudflare entry", () => {
  it.each([["cloudflare:workers"], ["@cloudflare/containers"]])("a business file importing %s fails dependency-cruiser", (specifier) => {
    const { status, output } = cruiseProbe(join(SRC, "jobs"), specifier);
    expect(status).not.toBe(0);
    expect(output).toContain("cfg12-probe-");
  });

  it.each([["cloudflare:workers"], ["@cloudflare/containers"]])("a file under platform/cloudflare importing %s passes", (specifier) => {
    const { status, output } = cruiseProbe(join(SRC, "platform/cloudflare"), specifier);
    expect(output).toBe("");
    expect(status).toBe(0);
  }, 60_000);
});
