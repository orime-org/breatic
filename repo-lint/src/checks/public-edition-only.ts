// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { createHash } from "node:crypto";
import { parse } from "yaml";
import type { Check, CheckContext, Finding } from "#repo-lint/check";
import { isScannableText, isTextContent, TEST_FILE } from "#repo-lint/file-kinds";
import { indexContents, indexPaths } from "#repo-lint/git-index";

/**
 * What marks one cloud edition's code, kept as SHA-256 hex digests so the
 * public repository can keep that edition out without naming it.
 */
export interface EditionMarks {
  /**
   * Lower-case words, literals and setting prefixes (`name_`): the cloud's
   * and its products' names, wherever they appear.
   */
  readonly terms: readonly string[];
  /**
   * Lower-case words that name the edition only in prose, such as a product
   * abbreviation that is an ordinary word inside package names; read only in
   * the rule files and the self-host guides.
   */
  readonly proseTerms: readonly string[];
  /** Repo-relative paths of its files whose names carry none of the terms. */
  readonly paths: readonly string[];
  /** npm package names only its ingest branch depends on. */
  readonly packages: readonly string[];
}

/**
 * Digests a mark the way the check compares it.
 * @param text A term (lower case), a path or a package name.
 * @returns Its SHA-256 hex digest.
 */
export function markDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * The cloud edition the public repository leaves to its private overlay
 * (inner#2181): the items of its move table, as digests.
 */
const OVERLAID_EDITION: EditionMarks = {
  terms: [
    "5a5c07672a4efaf609e62d921a60bf7cc0e9722a8b9608520d694520c0c41407",
    "ec2ca6ae595c68d8b28a58aecdcc28509854dc4870f6995228d6d5daefbfdb2d",
    "9863a94d5c59a2567bfb074ec972fdfa2fd1c987019d401a6185280fdc778ccc",
    "4b10fa2e59f866bbc7a9e6a3f496c5be689e3020f1f0146334f52b5e25f231e7",
    "26901580ff03d169835221fe1bd6a4b091d644ada1748d6ffb4de71cf36f397b",
    "74f908afb2db69599150d1bed08d048366e5e99fe0a245715aa0290cfc6597d9",
    "991c15fc3bac36b2352281007f16717e0b8e8a02b207b0b4bd8f2623747be0b8",
  ],
  proseTerms: ["83b4d2700144a5119985ddbe54b6c16d2d4081b1d04c20efe4268ad34a681a2a"],
  paths: [
    "f6af364ccb0a05da3c24046f330bb5fb1d2aa2c0605f0012954ee13a01fc9cc8",
    "8c95c18abd114f3bf7582b8a6033be57009dba31a4f442b8901c395ef409b195",
    "a6ae8f4f99fd08710214218427ad6599fec27ed52af72e32ba4d8c735fba2521",
    "71b29a41dd66566f109327cd3391d62d563295487f7934b9af28804b8c61dab2",
    "2f32f725a5b2e2d04e9712d499308bd2f07d6313debf20bc6f34bb78fae5b52f",
    "66e99deb505827645881d1cc536712f5861f774acc785a4ec187c446fd4fcee9",
    "a01199a1307978328c1734d7bd046793cd4ab332d19f11bd2b26f6373dd078fb",
    "01c0dbca171b8a90b778268ff443714aaba92da6463cbd2a660d9c343f59caad",
    "728e90355bbd8b5c5069e9b9941f6bf00e0ad73e1d9719b4e79897381a749d34",
    "bed3dcdc51c848e1365696bfc5aa9978851dd24d4920881998edf088c9ba3e76",
    "632c1d20c34955e5c8f16ca7d9728dd506cf2974f1324c4ce6e6b1e98dfd1269",
    "a4637c01f9e2469f31fe2c19e51f98f3ffaf5a4aceef1f20ce6470a63997f4a8",
    "89858108a097094e6bf366259d355987c3df5604379c1d0e6c241077e882905d",
    "47b8beb777a985b46c31dc2c946481f3a536734b98b46a335b86a695e819e27d",
    "99d391886415218da936030338e0534e0495d7851a693371eba561ee6babcec4",
  ],
  packages: [
    "9863a94d5c59a2567bfb074ec972fdfa2fd1c987019d401a6185280fdc778ccc",
    "c4b3b1b498a66948ef790ad7c4b34d7273779cc2676982c9807c2ea92f47adba",
    "0eb5b8727a7957632a52c54014308bd6ec1a7243cd98e573f2847481161e54f7",
    "a5f403bcc914de5602b49847b40f770f0793bb48a33754fe4e5047ea5e006f01",
    "59c36ce200e620d79d1f344af335f9c14e9bf43c5b0135df10955076ac458a35",
    "4568c8cff7316ae6cde622e69442f2f77112188bdf1d525e88c4aca1a755747e",
    "674795850264e5aaa1b7de50ed8565a52770880cc8f838aa7d5d4aee5905d87b",
    "e8aa1d8ebb4bb79119e7df9e526cc1089991a3707af6a4bc0db9c37469c3b2f0",
    "9043402da0ddf12f45b1a71e6925019336c448f3e11e5601d1bfdde8f338a463",
    "58515e9681237126916ae9760b47d9f8c6dec27108af55b9e8ec8c145d4ab7dd",
    "392874163a9634faac09c48b58adc5932ad1aac1c10d868376bffa9086cb3f1b",
  ],
};

/** Packages whose non-test source must name no other cloud (PS-42). */
const PRODUCT_SOURCE = /^packages\/(core|domain|server|worker|web|shared)\/src\//;

/** The ingest package, whose rule file and README are read for the terms. */
const INGEST = "packages/ingest/";

/** Files read as a whole for the edition's terms (PS-40, PS-41, PS-43, PS-44). */
const WORDED_FILES = [
  "THIRD-PARTY.md",
  ".env.dev",
  ".env.docker",
  ".github/workflows/ci.yml",
  ".dependency-cruiser.cjs",
  "AGENTS.md",
  `${INGEST}AGENTS.md`,
  `${INGEST}README.md`,
  "self-host/LOCAL.md",
  "self-host/LOCAL-CN.md",
  "self-host/DEVELOPMENT.md",
  "self-host/DEVELOPMENT-CN.md",
];

/** The guides that must send other clouds to the contact address (PS-44). */
const CONTACT_GUIDES = ["self-host/LOCAL.md", "self-host/LOCAL-CN.md"];
const CONTACT = "contact@breatic.ai";

/** The rule files and guides, where prose terms count too (PS-43, PS-44). */
const PROSE_FILES = new Set([
  "AGENTS.md",
  `${INGEST}AGENTS.md`,
  `${INGEST}README.md`,
  "self-host/LOCAL.md",
  "self-host/LOCAL-CN.md",
  "self-host/DEVELOPMENT.md",
  "self-host/DEVELOPMENT-CN.md",
]);

/**
 * The two environment templates (PS-40). Their markdown-table rows are the
 * mail-provider table, which names mail services, not where the deployment
 * runs, so the term scan and the filing scan skip them.
 */
const ENV_TEMPLATES = [".env.dev", ".env.docker"];

/**
 * A domain filing, named in English or in Chinese (written as an
 * escape so this file stays inside no-cjk).
 */
const FILING = /\bICP\b|\u5907\u6848/i;
const TABLE_ROW = /^#?\s*\|.*\|\s*$/;

/** A package.json's dependency sections and scripts. */
interface Manifest {
  readonly scripts?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly pnpm?: { readonly patchedDependencies?: Record<string, string> };
}

/**
 * Splits text into the lower-case forms a term is compared against: words,
 * and runs that keep `_`, `.` and `-` so a literal such as a file name or a
 * header survives.
 * @param text Any text.
 * @returns The distinct forms.
 */
function forms(text: string): Set<string> {
  const lower = text.toLowerCase();
  const words = lower.split(/[^a-z0-9]+/);
  const runs = lower.split(/[^a-z0-9_.-]+/).map((run) => run.replace(/^[.-]+|[.-]+$/g, ""));
  const prefixes = runs.filter((run) => run.includes("_")).map((run) => run.slice(0, run.indexOf("_") + 1));
  return new Set([...words, ...runs, ...prefixes].filter((form) => form.length > 0));
}

/**
 * Builds the check against one edition's marks.
 * @param marks The edition kept out of the public repository.
 * @returns The check.
 */
export function publicEditionOnlyFor(marks: EditionMarks): Check {
  const terms = new Set(marks.terms);
  const proseTerms = new Set([...marks.terms, ...marks.proseTerms]);
  const paths = new Set(marks.paths);
  const packages = new Set(marks.packages);

  /**
   * Finds the first of the edition's terms in some text.
   * @param text Any text.
   * @param prose Whether prose terms count as well.
   * @returns The form that matched, or undefined.
   */
  const termIn = (text: string, prose = false): string | undefined =>
    [...forms(text)].find((form) => (prose ? proseTerms : terms).has(markDigest(form)));

  return {
    name: "public-edition-only",
    description: "The public repository holds no file, dependency, setting or wording of a cloud edition it leaves to an overlay",
    run(context: CheckContext): Finding[] {
      const findings: Finding[] = [];
      const index = indexPaths(context.repoRoot);
      /**
       * Records a finding.
       * @param file Repo-relative path.
       * @param message What is wrong.
       * @param line 1-based line, when there is one.
       */
      const report = (file: string, message: string, line?: number): void => {
        findings.push(line === undefined ? { file, message } : { file, line, message });
      };
      const moveIt = "Move it to that edition's overlay; the public repository ships the cloud plug points and Cloudflare only.";

      // PS-37: no file of the edition.
      for (const path of index) {
        const term = termIn(path);
        if (term !== undefined || paths.has(markDigest(path))) {
          report(path, `This file belongs to a cloud edition left to an overlay${term === undefined ? "" : ` ("${term}")`}. ${moveIt}`);
        }
      }

      const sources = index.filter((path) => PRODUCT_SOURCE.test(path) && !TEST_FILE.test(path) && isScannableText(path));
      const manifests = ["package.json", "packages/ingest/package.json", "pnpm-lock.yaml", "turbo.json"];
      const text = indexContents(context.repoRoot, [...new Set([...manifests, ...WORDED_FILES, ...sources])]);
      /**
       * Reads a file as the index holds it.
       * @param file Repo-relative path, one of those read above.
       * @returns Its text.
       */
      const read = (file: string): string => text.get(file) ?? "";

      // PS-42, PS-40, PS-41, PS-43, PS-44: no term of the edition, line by line.
      for (const file of [...WORDED_FILES, ...sources]) {
        const body = read(file);
        if (!isTextContent(body)) continue;
        const prose = PROSE_FILES.has(file);
        const tableRowsAreMail = ENV_TEMPLATES.includes(file);
        body.split("\n").forEach((line, at) => {
          if (tableRowsAreMail && TABLE_ROW.test(line)) return;
          const term = termIn(line, prose);
          if (term !== undefined) report(file, `Names "${term}", which belongs to a cloud edition left to an overlay. ${moveIt}`, at + 1);
        });
      }

      // PS-40: the templates document CLOUD_PROVIDER and nothing about filing a domain.
      for (const file of ENV_TEMPLATES) {
        const lines = read(file).split("\n");
        if (!lines.some((line) => line.startsWith("CLOUD_PROVIDER="))) {
          report(file, "Has no CLOUD_PROVIDER= line; the template documents the cloud switch.");
        }
        lines.forEach((line, at) => {
          if (FILING.test(line) && !TABLE_ROW.test(line)) {
            report(file, "Mentions a domain filing, which belongs to another edition's deployment guide.", at + 1);
          }
        });
      }

      // PS-44: other clouds are sent to the contact address.
      for (const file of CONTACT_GUIDES) {
        if (!read(file).includes(CONTACT)) {
          report(file, `Does not send readers who need another cloud to ${CONTACT}.`);
        }
      }

      // PS-39: ingest declares none of the edition's packages or scripts, and keeps yaml.
      const ingest = JSON.parse(read("packages/ingest/package.json")) as Manifest;
      for (const name of Object.keys({ ...ingest.dependencies, ...ingest.devDependencies })) {
        if (packages.has(markDigest(name))) {
          report("packages/ingest/package.json", `Declares ${name}, which only a cloud edition left to an overlay uses. ${moveIt}`);
        }
      }
      if (ingest.dependencies?.["yaml"] === undefined) {
        report("packages/ingest/package.json", "No longer declares yaml, which the public ingest tests read config with.");
      }
      for (const script of Object.keys(ingest.scripts ?? {})) {
        if (termIn(script) !== undefined) {
          report("packages/ingest/package.json", `Has the script ${script} of a cloud edition left to an overlay. ${moveIt}`);
        }
      }
      const root = JSON.parse(read("package.json")) as Manifest;
      for (const patched of Object.keys(root.pnpm?.patchedDependencies ?? {})) {
        const name = patched.replace(/(?<=.)@[^@]*$/, "");
        if (packages.has(markDigest(name)) || termIn(name) !== undefined) {
          report("package.json", `Patches ${patched}, which only a cloud edition left to an overlay uses. ${moveIt}`);
        }
      }
      const lock = parse(read("pnpm-lock.yaml")) as {
        importers?: Record<string, { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> }>;
      };
      const ingestLock = lock.importers?.["packages/ingest"];
      for (const name of Object.keys({ ...ingestLock?.dependencies, ...ingestLock?.devDependencies })) {
        if (packages.has(markDigest(name))) {
          report("pnpm-lock.yaml", `The packages/ingest importer holds ${name}, which only a cloud edition left to an overlay uses.`);
        }
      }

      // PS-40: turbo passes CLOUD_PROVIDER through and none of the edition's settings.
      const turbo = JSON.parse(read("turbo.json")) as {
        globalPassThroughEnv?: string[];
        tasks?: { build?: { env?: string[] } };
      };
      for (const [where, names] of [
        ["globalPassThroughEnv", turbo.globalPassThroughEnv ?? []],
        ["tasks.build.env", turbo.tasks?.build?.env ?? []],
      ] as const) {
        if (!names.includes("CLOUD_PROVIDER")) report("turbo.json", `${where} does not carry CLOUD_PROVIDER.`);
        for (const name of names) {
          if (termIn(name) !== undefined) report("turbo.json", `${where} carries ${name}, a setting of a cloud edition left to an overlay. ${moveIt}`);
        }
      }
      return findings;
    },
  };
}

/**
 * The public repository holds the cloud plug points and the Cloudflare
 * implementation and nothing of the edition its private overlay adds
 * (inner#2181): none of that edition's files, dependencies, scripts,
 * settings or wording, in what the index is about to push. The index is
 * read rather than the working tree, so a tree with the overlay copied in
 * and not staged is clean.
 */
export const publicEditionOnly = publicEditionOnlyFor(OVERLAID_EDITION);
