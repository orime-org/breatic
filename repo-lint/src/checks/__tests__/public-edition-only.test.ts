// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { Finding } from "#repo-lint/check";
import {
  markDigest,
  publicEditionOnly,
  publicEditionOnlyFor,
} from "#repo-lint/checks/public-edition-only";
import { createContext } from "#repo-lint/context";
import {
  gitFixture,
  removeGitFixtures,
  writeFiles,
} from "#repo-lint/__tests__/git-fixture";

// inner#2181 design 4.15.3: the public repository holds the cloud plug
// points and the Cloudflare implementation; every item that belongs to one
// other cloud moves to that edition's private overlay. This check holds the
// lists of test spec cases PS-37 and PS-39 to PS-44 against what the index
// will push to the public repository. The registered check keeps its marks
// as digests; these cases build the same check over an example edition, and
// assemble every path of it so this file itself names no overlay path.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

const HEADER =
  "// Copyright (c) 2026 Orime, Inc.\n// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0\n";

/** The example cloud edition, as its overlay would name itself. */
const OTHER = "examplecloud";
const OTHER_UPPER = OTHER.toUpperCase();
/** Its table store product, and the prefix of its storage settings. */
const TABLE = "exampletable";
const STORE = "exo";

/** Packages only the example edition's branch of ingest uses. */
const PRIVATE_INGEST_PACKAGES = [
  TABLE,
  `@${OTHER}/compute-sdk`,
  `@${OTHER}/openapi-core`,
  "@example/typescript-runtime",
  "@example/s3-client",
  "@example/s3-presigner",
  "@example/node-server",
  "@example/node-errors",
  "example-dispatcher",
  "example-bundler",
  "example-runner",
] as const;

/** Files of the example edition whose names carry none of its terms. */
const PRIVATE_PATHS = [
  "packages/ingest/container/invoke-example.ts",
  "packages/ingest/web-reader/src/egress-example.ts",
  "packages/ingest/src/platform/__tests__/helpers/example-rig.ts",
  "packages/ingest/src/platform/__tests__/contracts/example-lock-contract.ts",
] as const;

/** The example edition's marks, digested the way the registered ones are. */
const exampleEdition = publicEditionOnlyFor({
  terms: [OTHER, TABLE, `${STORE}_`, "example_free_disk_gb", "example.txt", "x-example-country"].map(markDigest),
  proseTerms: [STORE].map(markDigest),
  paths: PRIVATE_PATHS.map(markDigest),
  packages: PRIVATE_INGEST_PACKAGES.map(markDigest),
});

/**
 * Builds the ingest manifest of the public tree.
 * @param patch Changes to its sections.
 * @returns The manifest as JSON text.
 */
function ingestManifest(patch: {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
} = {}): string {
  return `${JSON.stringify(
    {
      name: "@breatic/ingest",
      scripts: { dev: "wrangler dev", test: "vitest run", ...patch.scripts },
      dependencies: {
        "@breatic/shared": "workspace:*",
        yaml: "catalog:",
        zod: "catalog:",
        ...patch.dependencies,
      },
      devDependencies: {
        vitest: "catalog:",
        wrangler: "^4.158.0",
        ...patch.devDependencies,
      },
    },
    null,
    2,
  )}\n`;
}

/**
 * Builds the lockfile of the public tree.
 * @param extraIngestDependency A package to add to the ingest importer.
 * @returns The lockfile text.
 */
function lockfile(extraIngestDependency?: string): string {
  const extra =
    extraIngestDependency === undefined
      ? ""
      : `      '${extraIngestDependency}':\n        specifier: 1.0.0\n        version: 1.0.0\n`;
  return (
    "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    devDependencies:\n      turbo:\n        specifier: 2.5.0\n        version: 2.5.0\n\n" +
    "  packages/ingest:\n    dependencies:\n" +
    extra +
    "      yaml:\n        specifier: 'catalog:'\n        version: 2.8.1\n      zod:\n        specifier: 'catalog:'\n        version: 4.1.0\n" +
    "    devDependencies:\n      vitest:\n        specifier: 'catalog:'\n        version: 4.0.0\n"
  );
}

/**
 * Builds turbo.json of the public tree.
 * @param globalPassThroughEnv The global pass-through list.
 * @param buildEnv The build task's env list.
 * @returns The file's text.
 */
function turbo(
  globalPassThroughEnv: string[] = ["NODE_ENV", "DATABASE_URL", "CLOUD_PROVIDER"],
  buildEnv: string[] = ["VITE_API_BASE_URL", "VITE_COLLAB_URL", "CLOUD_PROVIDER"],
): string {
  return `${JSON.stringify(
    {
      globalPassThroughEnv,
      tasks: {
        build: { dependsOn: ["^build"], outputs: ["dist/**"], env: buildEnv },
      },
    },
    null,
    2,
  )}\n`;
}

const ENV_TEMPLATE =
  "# Storage\nCLOUD_PROVIDER=cloudflare                        # cloudflare\nR2_BUCKET=\nR2_ACCESS_KEY_ID=\nUPLOAD_BASE_URL=\n";

/** A public tree with nothing of another cloud in it. */
const PUBLIC_TREE: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "breatic", pnpm: { patchedDependencies: { "yjs@13.6.33": "patches/yjs@13.6.33.patch" } } }, null, 2)}\n`,
  "patches/yjs@13.6.33.patch": "diff --git a/x b/x\n",
  "packages/ingest/package.json": ingestManifest(),
  "pnpm-lock.yaml": lockfile(),
  "THIRD-PARTY.md": "# Third-party programs\n\nThe ingest container ships ffmpeg (GPL-2.0-or-later) as a separate program.\n",
  "turbo.json": turbo(),
  ".env.dev": ENV_TEMPLATE,
  ".env.docker": ENV_TEMPLATE,
  ".github/workflows/ci.yml":
    "jobs:\n  scripts:\n    steps:\n      - run: node --test scripts/release.test.mjs scripts/publish-images.test.mjs\n",
  ".dependency-cruiser.cjs": "module.exports = { forbidden: [], options: {} };\n",
  "AGENTS.md":
    "# breatic agent rules\n\n### Storage\n**Storage is Cloudflare R2, chosen only by `CLOUD_PROVIDER`, and the browser never writes to it directly.**\n\n### Cloudflare Worker environments\nEach worktree runs its own Worker.\n",
  "packages/ingest/AGENTS.md":
    "# @breatic/ingest\n\n## Two runtimes\nThe Worker runs on Cloudflare; code reaches the platform through `src/platform/types.ts`.\n\n## Deploy\nThe deploy Agent deploys the production Worker.\n",
  "packages/ingest/README.md": "# @breatic/ingest\n\nThe upload Worker.\n",
  "self-host/LOCAL.md":
    "# Local deployment\n\nThe public edition deploys on Cloudflare. For other cloud editions, contact contact@breatic.ai.\n",
  "self-host/LOCAL-CN.md":
    "# 本地部署\n\n公开版支持 Cloudflare 部署，其他云的版本请联系 contact@breatic.ai。\n",
  "self-host/DEVELOPMENT.md": "# Development\n\nRun `pnpm dev`.\n",
  "self-host/DEVELOPMENT-CN.md": "# 开发\n\n运行 `pnpm dev`。\n",
  "scripts/release.mjs": "export const releaseManifest = [];\n",
  "packages/core/src/config/schema.ts": `${HEADER}export const CLOUD_PROVIDERS = ["cloudflare"] as const;\n`,
  "packages/core/src/cloud/editions.ts": `${HEADER}import { cloudflare } from "@core/cloud/cloudflare.js";\nexport const EDITIONS = [cloudflare];\n`,
  "packages/domain/src/understand/private-address.ts": `${HEADER}/** Whether an address is private, judged the way the page reader judges it. */\nexport const x = 1;\n`,
  "packages/shared/src/http/reachable-address.ts": `${HEADER}/** Ranges a hand-written table forgets, such as carrier-grade NAT. */\nexport const y = 1;\n`,
  "packages/web/src/data/analytics/consent-decision.ts": `${HEADER}import { edition } from "@web/cloud/editions.js";\nvoid edition;\n`,
  "packages/ingest/src/platform/types.ts": `${HEADER}export interface Platform { readonly name: string }\n`,
  "packages/ingest/src/platform/cloudflare/app.ts": `${HEADER}export const app = 1;\n`,
  "packages/ingest/src/platform/__tests__/outbox.node.test.ts": `${HEADER}import { app } from "@ingest/platform/cloudflare/app.js";\nvoid app;\n`,
  "packages/ingest/src/platform/__tests__/contracts/outbox-contract.ts": `${HEADER}import type { Platform } from "@ingest/platform/types.js";\nexport type P = Platform;\n`,
};

afterAll(() => {
  removeGitFixtures();
});

/**
 * Runs the check over a fixture repository holding the public tree with
 * some files added or replaced.
 * @param changes Files added to, or replacing, the public tree.
 * @returns The distinct files reported, sorted.
 */
async function reportedFiles(changes: Record<string, string>): Promise<string[]> {
  const root = gitFixture({ ...PUBLIC_TREE, ...changes });
  const findings: Finding[] = await exampleEdition.run(createContext(root));
  return [...new Set(findings.map((finding) => finding.file))].sort();
}

describe("public-edition-only", () => {
  it("has a name without a cloud's name in it", () => {
    expect(publicEditionOnly.name).toBe("public-edition-only");
  });

  it("PS-37 PS-39 to PS-44 the public repository holds nothing of another cloud", async () => {
    expect(await publicEditionOnly.run(createContext(REPO_ROOT))).toEqual([]);
  });

  it("PS-37 PS-39 to PS-44 a public tree with the plug points and Cloudflare only is clean", async () => {
    expect(await reportedFiles({})).toEqual([]);
  });

  it("reads the index: overlay files written but not staged, and unstaged edits to public files, are not judged", async () => {
    // The state another edition's overlay leaves behind (design 4.15.2, 4.15.7
    // row 4): the overlay copied in and never staged. `pnpm lint:repo` must
    // stay green on that tree (PS-36), so only the index counts.
    const root = gitFixture(PUBLIC_TREE);
    writeFiles(root, {
      [`packages/ingest/src/platform/${OTHER}/app.ts`]: `${HEADER}export const app = 1;\n`,
      "packages/ingest/package.json": ingestManifest({ dependencies: { [TABLE]: "5.6.6" } }),
      "turbo.json": turbo(["NODE_ENV", "CLOUD_PROVIDER", `${OTHER_UPPER}_REGION`]),
      "THIRD-PARTY.md": `# Third-party programs\n\n## Other edition\n\n\`${TABLE}\` (Apache-2.0)\n`,
    });

    expect(await exampleEdition.run(createContext(root))).toEqual([]);
  });

  describe("PS-37 no file of the other cloud's implementation, build or deployment", () => {
    it.each([
      `packages/ingest/src/platform/${OTHER}/app.ts`,
      `packages/ingest/src/${OTHER}-entry.ts`,
      `packages/ingest/scripts/${OTHER}-build.mjs`,
      `packages/ingest/scripts/${OTHER}-bundle.d.mts`,
      `packages/ingest/scripts/${OTHER}-tables.ts`,
      `packages/ingest/${OTHER}/deploy.template`,
      `scripts/${OTHER}-web-publish.mjs`,
      `scripts/${OTHER}-web-publish.test.mjs`,
      `self-host/${OTHER_UPPER}.md`,
      `self-host/${OTHER_UPPER}-CN.md`,
      `patches/${TABLE}@5.6.6.patch`,
      `packages/ingest/src/platform/__tests__/outbox.${OTHER}.node.test.ts`,
      `packages/ingest/src/platform/__tests__/${OTHER}-deployment-smoke.node.test.ts`,
      `packages/ingest/src/platform/__tests__/helpers/memory-${TABLE}.ts`,
      `packages/ingest/src/platform/__tests__/contracts/${TABLE}-lock-contract.ts`,
      ...PRIVATE_PATHS,
    ])("reports %s", async (path) => {
      expect(await reportedFiles({ [path]: `${HEADER}export {};\n` })).toEqual([path]);
    });
  });

  describe("PS-39 no dependency, script, patch or notice of the other cloud", () => {
    it.each(
      PRIVATE_INGEST_PACKAGES.flatMap((name) => [
        [name, "dependencies"] as const,
        [name, "devDependencies"] as const,
      ]),
    )("reports ingest declaring %s in %s", async (name, section) => {
      expect(
        await reportedFiles({
          "packages/ingest/package.json": ingestManifest({ [section]: { [name]: "1.0.0" } }),
        }),
      ).toEqual(["packages/ingest/package.json"]);
    });

    it("reports ingest no longer declaring yaml", async () => {
      const manifest = JSON.parse(ingestManifest()) as {
        dependencies: Record<string, string>;
      };
      delete manifest.dependencies["yaml"];
      expect(
        await reportedFiles({
          "packages/ingest/package.json": `${JSON.stringify(manifest, null, 2)}\n`,
        }),
      ).toEqual(["packages/ingest/package.json"]);
    });

    it.each([`${OTHER}:build`, `${OTHER}:tables`])("reports an ingest script named %s", async (script) => {
      expect(
        await reportedFiles({
          "packages/ingest/package.json": ingestManifest({ scripts: { [script]: "node scripts/x.mjs" } }),
        }),
      ).toEqual(["packages/ingest/package.json"]);
    });

    it("reports a root patchedDependencies key for the edition's table store", async () => {
      const root = {
        name: "breatic",
        pnpm: {
          patchedDependencies: {
            "yjs@13.6.33": "patches/yjs@13.6.33.patch",
            [`${TABLE}@5.6.6`]: "patches/yjs@13.6.33.patch",
          },
        },
      };
      expect(
        await reportedFiles({ "package.json": `${JSON.stringify(root, null, 2)}\n` }),
      ).toEqual(["package.json"]);
    });

    it.each(PRIVATE_INGEST_PACKAGES)(
      "reports the lockfile's packages/ingest importer holding %s",
      async (name) => {
        expect(await reportedFiles({ "pnpm-lock.yaml": lockfile(name) })).toEqual(["pnpm-lock.yaml"]);
      },
    );

    it.each([`\`${TABLE}\` (Apache-2.0)`, `\`@${OTHER}/compute-sdk\` (Apache-2.0)`])(
      "reports THIRD-PARTY.md naming %s",
      async (line) => {
        expect(
          await reportedFiles({ "THIRD-PARTY.md": `${PUBLIC_TREE["THIRD-PARTY.md"]}\n${line}\n` }),
        ).toEqual(["THIRD-PARTY.md"]);
      },
    );
  });

  it("does not report the prose term inside another package's name", async () => {
    expect(
      await reportedFiles({ "THIRD-PARTY.md": `${PUBLIC_TREE["THIRD-PARTY.md"]}\n\`@acme-${STORE}/redlock\` (MIT)\n` }),
    ).toEqual([]);
  });

  describe("PS-40 turbo.json and the environment templates carry only CLOUD_PROVIDER", () => {
    it.each([`${OTHER_UPPER}_REGION`, "EXO_BUCKET", "EXO_TEST_BUCKET"])(
      "reports %s in globalPassThroughEnv",
      async (name) => {
        expect(
          await reportedFiles({ "turbo.json": turbo(["NODE_ENV", "CLOUD_PROVIDER", name]) }),
        ).toEqual(["turbo.json"]);
      },
    );

    it.each([`${OTHER_UPPER}_REGION`, "EXO_PUBLIC_BASE_URL"])("reports %s in the build task's env", async (name) => {
      expect(
        await reportedFiles({
          "turbo.json": turbo(undefined, ["VITE_API_BASE_URL", "CLOUD_PROVIDER", name]),
        }),
      ).toEqual(["turbo.json"]);
    });

    it("reports globalPassThroughEnv without CLOUD_PROVIDER", async () => {
      expect(await reportedFiles({ "turbo.json": turbo(["NODE_ENV", "DATABASE_URL"]) })).toEqual([
        "turbo.json",
      ]);
    });

    it("reports the build task's env without CLOUD_PROVIDER", async () => {
      expect(
        await reportedFiles({ "turbo.json": turbo(undefined, ["VITE_API_BASE_URL"]) }),
      ).toEqual(["turbo.json"]);
    });

    it.each([".env.dev", ".env.docker"])("reports %s without a CLOUD_PROVIDER= line", async (file) => {
      expect(await reportedFiles({ [file]: "# Storage\nR2_BUCKET=\n" })).toEqual([file]);
    });

    it.each([
      [".env.dev", `${OTHER_UPPER}_REGION=`],
      [".env.dev", "EXO_BUCKET="],
      [".env.docker", `${OTHER_UPPER}_ACCESS_KEY_ID=`],
      [".env.docker", "EXO_S3_ENDPOINT="],
    ])("reports %s holding the variable line %s", async (file, line) => {
      expect(await reportedFiles({ [file]: `${ENV_TEMPLATE}${line}\n` })).toEqual([file]);
    });

    it.each([
      [".env.dev", "# The domain needs an ICP filing."],
      [".env.docker", "# The domain needs an ICP filing."],
    ])("reports %s mentioning the filing: %s", async (file, line) => {
      expect(await reportedFiles({ [file]: `${ENV_TEMPLATE}${line}\n` })).toEqual([file]);
    });

    // The mail-provider table names a sender that needs a filed domain; that row is
    // about mail, not about where the deployment runs, so the word alone is not reported.
    it("does not report the mail-provider row that names a filed domain", async () => {
      expect(await reportedFiles({ ".env.dev": `${ENV_TEMPLATE}#   | Tencent SES  | smtp.qcloudmail.com | 465 | 200/d | 国内备案域名 |\n` })).toEqual([]);
    });

    it("does not report the mail-provider row that names the edition's mail service", async () => {
      expect(
        await reportedFiles({ ".env.docker": `${ENV_TEMPLATE}#   | Examplecloud DM | smtpdm.${OTHER}.com | 465 | 200/d | sender address |\n` }),
      ).toEqual([]);
    });
  });

  describe("PS-41 CI and dependency-cruiser name no other cloud", () => {
    it("reports ci.yml running the edition's web publish test", async () => {
      expect(
        await reportedFiles({
          ".github/workflows/ci.yml":
            `jobs:\n  scripts:\n    steps:\n      - run: node --test scripts/release.test.mjs scripts/${OTHER}-web-publish.test.mjs\n`,
        }),
      ).toEqual([".github/workflows/ci.yml"]);
    });

    it.each([OTHER, "Examplecloud", OTHER_UPPER])(
      "reports .dependency-cruiser.cjs naming %s, whatever the case",
      async (name) => {
        expect(
          await reportedFiles({
            ".dependency-cruiser.cjs": `module.exports = { forbidden: [{ name: "ingest-${name}-sdks", comment: "${name} branch" }], options: {} };\n`,
          }),
        ).toEqual([".dependency-cruiser.cjs"]);
      },
    );
  });

  describe("PS-42 product source names no other cloud", () => {
    it.each(["core", "domain", "server", "worker", "web", "shared"])(
      "reports a non-test source of %s holding the edition's name as a literal",
      async (pkg) => {
        const path = `packages/${pkg}/src/cloud-choice.ts`;
        expect(
          await reportedFiles({ [path]: `${HEADER}export const cloud = "${OTHER}";\n` }),
        ).toEqual([path]);
      },
    );

    it.each([
      `export const cloud = '${OTHER}';`,
      `export const service = "${OTHER}-compute:mini-tool";`,
      "export const EXAMPLE_FREE_DISK_GB = 0.5;",
      `export const ${OTHER_UPPER}_REQUIRED = [] as const;`,
      'export const GEO = "/example.txt";',
      'export const HEADER_NAME = "X-Example-Country";',
    ])("reports a non-test source holding: %s", async (line) => {
      const path = "packages/core/src/cloud-choice.ts";
      expect(await reportedFiles({ [path]: `${HEADER}${line}\n` })).toEqual([path]);
    });

    it("leaves a test file holding the literal alone", async () => {
      expect(
        await reportedFiles({
          "packages/core/src/__tests__/cloud-choice.test.ts": `${HEADER}const rejected = "${OTHER}";\nvoid rejected;\n`,
        }),
      ).toEqual([]);
    });

    it.each([
      "packages/domain/src/understand/private-address.ts",
      "packages/shared/src/http/reachable-address.ts",
    ])("reports a comment in %s naming the edition", async (path) => {
      expect(
        await reportedFiles({
          [path]: `${HEADER}/** Carrier-grade NAT, where Examplecloud's metadata service lives. */\nexport const x = 1;\n`,
        }),
      ).toEqual([path]);
    });
  });

  describe("PS-43 the rule files and the ingest README name no other cloud", () => {
    it.each(["EXO on the other cloud", "R2 on Cloudflare and storage on Examplecloud"])(
      "reports the root AGENTS.md Storage section holding: %s",
      async (text) => {
        expect(
          await reportedFiles({
            "AGENTS.md": `# breatic agent rules\n\n### Storage\n**Storage is ${text}.**\n\n### Cloudflare Worker environments\nEach worktree runs its own Worker.\n`,
          }),
        ).toEqual(["AGENTS.md"]);
      },
    );

    it("reports the edition's branch heading in the ingest AGENTS.md", async () => {
      expect(
        await reportedFiles({
          "packages/ingest/AGENTS.md": `${PUBLIC_TREE["packages/ingest/AGENTS.md"]}\n## Examplecloud branch\nRuns on its functions.\n`,
        }),
      ).toEqual(["packages/ingest/AGENTS.md"]);
    });

    it.each(["Examplecloud", TABLE, `@${OTHER}`])(
      "reports the ingest AGENTS.md Two runtimes section holding %s",
      async (word) => {
        expect(
          await reportedFiles({
            "packages/ingest/AGENTS.md": `# @breatic/ingest\n\n## Two runtimes\nThe Worker runs on Cloudflare; the other branch uses ${word}.\n\n## Deploy\nThe deploy Agent deploys the production Worker.\n`,
          }),
        ).toEqual(["packages/ingest/AGENTS.md"]);
      },
    );

    it.each(["AGENTS.md", "packages/ingest/AGENTS.md", "packages/ingest/README.md"])(
      "reports %s linking the edition's self-host guide",
      async (path) => {
        expect(
          await reportedFiles({
            [path]: `${PUBLIC_TREE[path]}\nSee [the other deployment](self-host/${OTHER_UPPER}.md).\n`,
          }),
        ).toEqual([path]);
      },
    );
  });

  describe("PS-44 the self-host guides point other clouds at the contact address", () => {
    it.each(
      [
        "self-host/LOCAL.md",
        "self-host/LOCAL-CN.md",
        "self-host/DEVELOPMENT.md",
        "self-host/DEVELOPMENT-CN.md",
      ].flatMap((path) =>
        [`See [the other deployment](${OTHER_UPPER}.md).`, "Set `EXO_BUCKET`.", `Set \`${OTHER_UPPER}_REGION\`.`].map(
          (line) => [path, line] as const,
        ),
      ),
    )("reports %s holding: %s", async (path, line) => {
      expect(await reportedFiles({ [path]: `${PUBLIC_TREE[path]}\n${line}\n` })).toEqual([path]);
    });

    it.each(["self-host/LOCAL.md", "self-host/LOCAL-CN.md"])(
      "reports %s without the contact address for other cloud editions",
      async (path) => {
        expect(await reportedFiles({ [path]: "# Local deployment\n\nThe public edition deploys on Cloudflare.\n" })).toEqual([
          path,
        ]);
      },
    );
  });
});
