// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import type { Check, CheckContext, Finding } from "#repo-lint/check";
import { indexGrep, indexPaths } from "#repo-lint/git-index";

/**
 * Where another cloud edition's overlay puts its files: a directory beside
 * Cloudflare's under a package's `src/cloud/` or ingest's `src/platform/`,
 * and a per-cloud override beside a top-level `config/*.yaml`. `__tests__/`
 * is where the public tests of those plug points live, not a cloud.
 */
const OVERLAY_FILE = [
  /^packages\/[^/]+\/src\/cloud\/(?!cloudflare\/|__tests__\/)[^/]+\//,
  /^packages\/ingest\/src\/platform\/(?!cloudflare\/|__tests__\/)[^/]+\//,
  /^config\/[^/]+\.[^/.]+\.yaml$/,
];

/**
 * A reference to one of those paths, written as a package alias, a
 * `src/`-relative path or a config path. A name assembled at runtime
 * (`${cloud}`) is not a reference to a file.
 */
const OVERLAY_REFERENCE = [
  /(?:\bsrc|@[\w-]+)\/cloud\/(?!cloudflare\/|__tests__\/)[\w-]+\//,
  /(?:\bsrc|@ingest)\/platform\/(?!cloudflare\/|__tests__\/)[\w-]+\//,
  /\bconfig\/[\w-]+\.[\w-]+\.yaml\b/,
];

/** The same three shapes for `git grep -E`, which has no lookahead. */
const PREFILTER = "/(cloud|platform)/[A-Za-z0-9_-]+/|config/[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.yaml";

/**
 * Public code, tests and configuration never reference a cloud edition's
 * overlay, and the index never holds an overlay file.
 *
 * The public repository ships the cloud plug points and the Cloudflare
 * implementation; another edition copies its implementation into those
 * overlay paths at build time and never stages it. A public file that
 * imports, includes or lists one of them breaks the public build and leaks
 * the edition's layout, so it is reported; an overlay file in the index is
 * about to be pushed, so it is reported too. The index is read rather than
 * the working tree: a tree with an overlay copied in and not staged is clean.
 */
export const noOverlayReference = {
  name: "no-overlay-reference",
  description: "Public files reference no cloud edition overlay path, and the index holds none",
  run(context: CheckContext): Finding[] {
    const findings: Finding[] = [];
    for (const file of indexPaths(context.repoRoot)) {
      if (OVERLAY_FILE.some((pattern) => pattern.test(file))) {
        findings.push({
          file,
          message: "An overlay file is staged. Cloud edition overlays are copied in at build time and never committed to the public repository; unstage it.",
        });
      }
    }
    for (const match of indexGrep(context.repoRoot, PREFILTER)) {
      const hit = OVERLAY_REFERENCE.map((pattern) => pattern.exec(match.text)).find(Boolean);
      if (hit) {
        findings.push({
          file: match.file,
          line: match.line,
          message: `References the overlay path "${hit[0]}", which the public repository does not have. Reach the cloud through the plug point (src/cloud/editions.ts, src/platform/types.ts, readConfigYaml) instead.`,
        });
      }
    }
    return findings;
  },
} satisfies Check;
