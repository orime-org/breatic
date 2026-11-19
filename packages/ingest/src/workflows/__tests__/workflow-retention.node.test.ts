// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The four Workflows and their retention in `wrangler.toml.template` (#1532
 * design 4.1, 4.6, 4.11, item 11).
 *
 * Instances are never deleted during a task: each Workflow's
 * `default_retention` keeps successful (and terminated) and errored instances
 * for one day, far past the two-hour task cap, so within a task the same id
 * always gets 10405 and the platform clears the params (the sealed key among
 * them) after a day. Wrangler does not inherit `[[workflows]]` into
 * `[env.production]`, so each one is written there again.
 *
 * The template is committed, unlike `wrangler.toml`; it is what every local
 * copy and the production handoff start from.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TEMPLATE = readFileSync(
  fileURLToPath(new URL("../../../wrangler.toml.template", import.meta.url)),
  "utf8",
);

/** The four bindings and the class each runs (design 4.6, 4.9). */
const WORKFLOWS: Record<string, string> = {
  UPLOAD_FINISH_WORKFLOW: "UploadFinishWorkflow",
  FETCH_WORKFLOW: "FetchWorkflow",
  PEAKS_WORKFLOW: "PeaksWorkflow",
  AIGC_WORKFLOW: "AigcWorkflow",
};

/** One `[[workflows]]` entry as written. */
interface Entry {
  binding?: string;
  class_name?: string;
  success_retention?: string;
  error_retention?: string;
}

/**
 * The uncommented `[[<scope>]]` entries, with keys from their own lines, an
 * inline `default_retention = { ... }` or a `[<scope>.default_retention]`
 * sub-table.
 * @param scope - `workflows` or `env.production.workflows`.
 * @returns The entries in order.
 */
function entries(scope: string): Entry[] {
  const found: Entry[] = [];
  let current: Entry | null = null;
  let inRetention = false;
  for (const raw of TEMPLATE.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#") || line === "") continue;
    if (line.startsWith("[")) {
      inRetention = false;
      if (line === `[[${scope}]]`) {
        current = {};
        found.push(current);
      } else if (line === `[${scope}.default_retention]` && current !== null) {
        inRetention = true;
      } else {
        current = null;
      }
      continue;
    }
    if (current === null) continue;
    const pair = /^([a-z_]+)\s*=\s*(.+)$/.exec(line);
    if (pair === null) continue;
    const [, key, value] = pair as unknown as [string, string, string];
    if (key === "default_retention") {
      for (const inner of value.matchAll(/(success_retention|error_retention)\s*=\s*("[^"]*"|\d+)/g)) {
        current[inner[1] as "success_retention"] = inner[2]!.replace(/"/g, "");
      }
    } else if (inRetention || key === "binding" || key === "class_name") {
      (current as Record<string, string>)[key] = value.replace(/^"|"$/g, "").trim();
    }
  }
  return found;
}

/**
 * Whether a written retention is one day.
 * @param value - The value as written.
 * @returns True for "1 day", "1 days", "24 hours" or 86400000.
 */
function isOneDay(value: string | undefined): boolean {
  return value !== undefined && /^(1 days?|24 hours|86400000)$/.test(value);
}

describe.each(["workflows", "env.production.workflows"])("[[%s]] in wrangler.toml.template", (scope) => {
  it("binds the four Workflows to their classes", () => {
    const bound = Object.fromEntries(entries(scope).map((e) => [e.binding, e.class_name]));
    expect(bound).toEqual(WORKFLOWS);
  });

  it("keeps successful and errored instances for one day", () => {
    const kept = entries(scope);
    expect(kept).toHaveLength(4);
    for (const entry of kept) {
      expect(isOneDay(entry.success_retention), `${entry.binding} success_retention`).toBe(true);
      expect(isOneDay(entry.error_retention), `${entry.binding} error_retention`).toBe(true);
    }
  });
});
