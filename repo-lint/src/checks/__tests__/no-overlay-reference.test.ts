// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { noOverlayReference } from "#repo-lint/checks/no-overlay-reference";
import { createContext } from "#repo-lint/context";
import { runChecks } from "#repo-lint/runner";
import {
  gitFixture,
  removeGitFixtures,
  writeFiles,
} from "#repo-lint/__tests__/git-fixture";

// inner#2181 design 4.15.7 row 4: overlay paths are exactly three classes,
// `packages/*/src/cloud/<cloud>/`, `packages/ingest/src/platform/<cloud>/`
// (<cloud> is not cloudflare) and `config/*.<cloud>.yaml`. The check reads
// the index with `git grep --cached` and reports every reference to those
// paths, and every file of those classes the index holds.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/**
 * A cloud edition the public tree does not install. Every overlay path below
 * is assembled from it, so this file holds no overlay reference itself and
 * the PS-32 run over the repository stays meaningful.
 */
const OTHER = "examplecloud";

const HEADER =
  "// Copyright (c) 2026 Orime, Inc.\n// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0\n";

/**
 * A public tree that uses the cloud plug points and the Cloudflare
 * implementation only. Its `__tests__/` directories sit under `src/cloud/`
 * and `src/platform/`, where the repository keeps them, and are not overlay
 * paths.
 */
const PUBLIC_TREE: Record<string, string> = {
  "packages/core/src/cloud/types.ts": `${HEADER}export interface CloudEdition { readonly name: string }\n`,
  "packages/core/src/cloud/cloudflare.ts": `${HEADER}import type { CloudEdition } from "@core/cloud/types.js";\nexport const cloudflare: CloudEdition = { name: "cloudflare" };\n`,
  "packages/core/src/cloud/editions.ts": `${HEADER}import { cloudflare } from "@core/cloud/cloudflare.js";\nexport const EDITIONS = [cloudflare];\n`,
  "packages/core/src/cloud/__tests__/editions.test.ts": `${HEADER}import { EDITIONS } from "@core/cloud/editions.js";\nvoid EDITIONS;\n`,
  "packages/domain/src/credit/container-cost.ts": `${HEADER}import { edition } from "@domain/cloud/editions.js";\nvoid edition;\n`,
  "packages/ingest/src/platform/types.ts": `${HEADER}export interface Platform { readonly name: string }\n`,
  "packages/ingest/src/platform/cloudflare/app.ts": `${HEADER}import type { Platform } from "@ingest/platform/types.js";\nexport const app: Platform = { name: "cloudflare" };\n`,
  "packages/ingest/src/platform/__tests__/outbox.node.test.ts": `${HEADER}import { app } from "@ingest/platform/cloudflare/app.js";\nvoid app;\n`,
  "packages/ingest/vitest.config.ts": `${HEADER}export default { test: { include: ["src/**/*.node.test.ts", "src/platform/cloudflare/**"] } };\n`,
  "config/mini-tools.yaml": "concurrency: 4\n",
  "config/storage.yaml": "page_size: 50\n",
  "turbo.json": '{"tasks":{"build":{"inputs":["config/mini-tools.yaml","config/storage.yaml"]}}}\n',
};

afterAll(() => {
  removeGitFixtures();
});

/**
 * Runs the check over a fixture repository holding the public tree plus
 * the given files.
 * @param extra Files added to, or replacing, the public tree.
 * @returns What the check found.
 */
async function findingsWith(extra: Record<string, string>): Promise<
  Awaited<ReturnType<typeof noOverlayReference.run>>
> {
  const root = gitFixture({ ...PUBLIC_TREE, ...extra });
  return noOverlayReference.run(createContext(root));
}

describe("no-overlay-reference", () => {
  it("has a name without a cloud's name in it", () => {
    expect(noOverlayReference.name).toBe("no-overlay-reference");
  });

  it("PS-32 the public repository references no overlay path", async () => {
    expect(await noOverlayReference.run(createContext(REPO_ROOT))).toEqual([]);
  });

  it("PS-32 a public tree using only the plug points and Cloudflare is clean", async () => {
    expect(await findingsWith({})).toEqual([]);
  });

  it(`PS-33 a tracked domain source importing @core/cloud/${OTHER}/ is reported once, at its line`, async () => {
    const root = gitFixture({
      ...PUBLIC_TREE,
      "packages/domain/src/x.ts": `${HEADER}import { a } from "@core/cloud/${OTHER}/index.js";\nvoid a;\n`,
    });
    const [result] = await runChecks([noOverlayReference], createContext(root));

    // repo-lint's entry (src/main.ts) exits 1 whenever a check returns
    // findings, so a run that errors instead would not prove the exit code.
    expect(result?.error).toBeUndefined();
    expect(result?.findings).toHaveLength(1);
    expect(result?.findings[0]).toMatchObject({ file: "packages/domain/src/x.ts", line: 3 });
  });

  it(`PS-34 a tracked test referencing @ingest/platform/${OTHER}/ is reported once (tests are in scope)`, async () => {
    const findings = await findingsWith({
      "packages/ingest/src/platform/__tests__/y.node.test.ts": `${HEADER}import { app } from "@ingest/platform/${OTHER}/app.js";\nvoid app;\n`,
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe(
      "packages/ingest/src/platform/__tests__/y.node.test.ts",
    );
  });

  it(`PS-35 a vitest include of src/platform/${OTHER}/** is reported once, in packages/ingest/vitest.config.ts`, async () => {
    const findings = await findingsWith({
      "packages/ingest/vitest.config.ts": `${HEADER}export default { test: { include: ["src/**/*.node.test.ts", "src/platform/${OTHER}/**"] } };\n`,
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe("packages/ingest/vitest.config.ts");
  });

  it(`PS-35 a turbo.json naming config/mini-tools.${OTHER}.yaml is reported once, in turbo.json`, async () => {
    const findings = await findingsWith({
      "turbo.json": `{"tasks":{"build":{"inputs":["config/mini-tools.yaml","config/mini-tools.${OTHER}.yaml"]}}}\n`,
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe("turbo.json");
  });

  it.each([
    `packages/core/src/cloud/${OTHER}/index.ts`,
    `packages/ingest/src/platform/${OTHER}/app.ts`,
    `config/storage.${OTHER}.yaml`,
  ])("4.15.7 row 4: a file of an overlay path class held in the index is itself reported: %s", async (path) => {
    const findings = await findingsWith({ [path]: `${HEADER}export {};\n` });

    expect(findings.map((finding) => finding.file)).toEqual([path]);
  });

  it("4.15.7 row 4: overlay files written but not staged, and an unstaged editions.ts swap, are not reported", async () => {
    // The state another edition's overlay leaves behind: the overlay copied in and
    // never staged, so the index still holds the public content.
    const root = gitFixture(PUBLIC_TREE);
    writeFiles(root, {
      [`packages/core/src/cloud/${OTHER}/index.ts`]: `${HEADER}export const other = { name: "${OTHER}" };\n`,
      "packages/core/src/cloud/editions.ts": `${HEADER}import { cloudflare } from "@core/cloud/cloudflare.js";\nimport { other } from "@core/cloud/${OTHER}/index.js";\nexport const EDITIONS = [cloudflare, other];\n`,
      [`config/mini-tools.${OTHER}.yaml`]: "concurrency: 2\n",
    });

    expect(await noOverlayReference.run(createContext(root))).toEqual([]);
  });
});
