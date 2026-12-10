// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { describe, expect, it } from "vitest";
import { fastCheckSetupLoaded } from "#repo-lint/checks/fast-check-setup-loaded";
import { fakeContext } from "#repo-lint/__tests__/fake-context";

/** A package manifest that depends on fast-check. */
const USES = JSON.stringify({ name: "@breatic/a", devDependencies: { "fast-check": "catalog:" } });

/** A vitest config that loads the shared setup. */
const LOADS = 'export default defineConfig({ test: { setupFiles: [resolve(__dirname, "../../scripts/vitest-fast-check.mjs")] } });\n';

/** A vitest config that does not. */
const SKIPS = "export default defineConfig({ test: {} });\n";

describe("fast-check-setup-loaded", () => {
  it("says nothing when every config of a fast-check package loads the setup", () => {
    const findings = fastCheckSetupLoaded.run(fakeContext({
      "scripts/vitest-fast-check.mjs": "",
      "packages/a/package.json": USES,
      "packages/a/vitest.config.ts": LOADS,
      "packages/a/vitest.integration.config.ts": LOADS,
      "packages/a/web-reader/vitest.config.ts": LOADS,
    }));

    expect(findings).toEqual([]);
  });

  it("reports each config of a fast-check package that leaves the setup out", () => {
    const findings = fastCheckSetupLoaded.run(fakeContext({
      "scripts/vitest-fast-check.mjs": "",
      "packages/a/package.json": USES,
      "packages/a/vitest.config.ts": LOADS,
      "packages/a/vitest.integration.config.ts": SKIPS,
      "packages/a/web-reader/vitest.config.mts": SKIPS,
    }));

    expect(findings.map((finding) => finding.file).sort()).toEqual([
      "packages/a/vitest.integration.config.ts",
      "packages/a/web-reader/vitest.config.mts",
    ]);
    expect(findings[0]?.message).toContain("scripts/vitest-fast-check.mjs");
  });

  it("accepts a config that spreads its base's test settings without replacing setupFiles", () => {
    const findings = fastCheckSetupLoaded.run(fakeContext({
      "scripts/vitest-fast-check.mjs": "",
      "packages/a/package.json": USES,
      "packages/a/vitest.config.ts": LOADS,
      "packages/a/vitest.integration.config.ts": "export default defineConfig({ ...base, test: { ...base.test, include: [] } });\n",
      "packages/a/vitest.coverage.config.ts": 'export default defineConfig({ test: { projects: ["./vitest.config.ts", "./vitest.integration.config.ts"] } });\n',
    }));

    expect(findings).toEqual([]);
  });

  it("reports a config that spreads its base but replaces setupFiles without the setup", () => {
    const findings = fastCheckSetupLoaded.run(fakeContext({
      "scripts/vitest-fast-check.mjs": "",
      "packages/a/package.json": USES,
      "packages/a/vitest.config.ts": LOADS,
      "packages/a/vitest.integration.config.ts": 'export default defineConfig({ test: { ...base.test, setupFiles: ["./env.ts"] } });\n',
    }));

    expect(findings.map((finding) => finding.file)).toEqual(["packages/a/vitest.integration.config.ts"]);
  });

  it("reports a config that names the setup only in a comment", () => {
    const findings = fastCheckSetupLoaded.run(fakeContext({
      "scripts/vitest-fast-check.mjs": "",
      "packages/a/package.json": USES,
      "packages/a/vitest.config.ts": "// setupFiles was \"../../scripts/vitest-fast-check.mjs\"\nexport default defineConfig({ test: { setupFiles: [\"./setup.ts\"] } });\n",
    }));

    expect(findings.map((finding) => finding.file)).toEqual(["packages/a/vitest.config.ts"]);
  });

  it("reads a glob inside a string as code, not as the start of a comment", () => {
    const findings = fastCheckSetupLoaded.run(fakeContext({
      "scripts/vitest-fast-check.mjs": "",
      "packages/a/package.json": USES,
      "packages/a/vitest.config.ts":
        'export default defineConfig({ test: { exclude: ["src/**/*.integration.test.ts"], setupFiles: ["../../scripts/vitest-fast-check.mjs"] } });\n',
    }));

    expect(findings).toEqual([]);
  });

  it("reads a regular expression ending in an escaped slash as code", () => {
    const findings = fastCheckSetupLoaded.run(fakeContext({
      "scripts/vitest-fast-check.mjs": "",
      "packages/a/package.json": USES,
      "packages/a/vitest.config.ts":
        'export default defineConfig({\n  test: {\n    setupFiles: ["../../scripts/vitest-fast-check.mjs"],\n    server: { deps: { inline: [/^@breatic\\//] } },\n  },\n});\n',
    }));

    expect(findings).toEqual([]);
  });

  it("reports a file whose inline projects do not all load the setup", () => {
    const twoProjects =
      'const workers = defineConfig({ test: { name: "workers", setupFiles: ["../../scripts/vitest-fast-check.mjs"] } });\n' +
      'const node = defineConfig({ test: { name: "node", include: ["**/*.node.test.ts"] } });\n' +
      "export default defineConfig({ test: { projects: [workers, node] } });\n";
    const findings = fastCheckSetupLoaded.run(fakeContext({
      "scripts/vitest-fast-check.mjs": "",
      "packages/a/package.json": USES,
      "packages/a/vitest.config.ts": twoProjects,
    }));

    expect(findings.map((finding) => finding.file)).toEqual(["packages/a/vitest.config.ts"]);
  });

  it("leaves packages without fast-check alone", () => {
    const findings = fastCheckSetupLoaded.run(fakeContext({
      "scripts/vitest-fast-check.mjs": "",
      "packages/b/package.json": JSON.stringify({ name: "@breatic/b", devDependencies: { vitest: "catalog:" } }),
      "packages/b/vitest.config.ts": SKIPS,
    }));

    expect(findings).toEqual([]);
  });

  it("reports a missing shared setup file", () => {
    const findings = fastCheckSetupLoaded.run(fakeContext({
      "packages/a/package.json": USES,
      "packages/a/vitest.config.ts": LOADS,
    }));

    expect(findings.map((finding) => finding.file)).toEqual(["scripts/vitest-fast-check.mjs"]);
  });
});
