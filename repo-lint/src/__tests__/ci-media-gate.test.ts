// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Job {
  needs?: string | string[];
  "continue-on-error"?: boolean | string;
  if?: string;
  steps?: { "continue-on-error"?: boolean | string; name?: string; env?: Record<string, string>; run?: string }[];
}
interface Workflow { jobs: Record<string, Job> }
const workflow = parse(readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8")) as Workflow;

/**
 * Read all upstream jobs without assuming a direct edge.
 * @throws {Error} If the workflow names a job that does not exist.
 */
function ancestors(jobs: Workflow["jobs"], name: string, seen = new Set<string>()): Set<string> {
  const job = jobs[name];
  if (!job) throw new Error(`Missing job: ${name}`);
  for (const parent of typeof job.needs === "string" ? [job.needs] : job.needs ?? []) {
    if (seen.has(parent)) continue;
    seen.add(parent);
    ancestors(jobs, parent, seen);
  }
  return seen;
}

/** Read which consumers changed the release chain’s fixed success-gated conditions. */
function changesConsumerConditions(jobs: Workflow["jobs"]): string[] {
  return ["docker", "publish-images"].filter((name) => {
    const condition = jobs[name]!.if;
    return name === "docker" ? condition !== undefined : condition !== "startsWith(github.ref, 'refs/tags/')";
  });
}

describe("the production media test gates every release", () => {
  it("blocks the required check, Docker builds and image publication until media tests pass", () => {
    for (const job of ["lint-typecheck-test", "docker", "publish-images"]) {
      expect([...ancestors(workflow.jobs, job)], job).toContain("test-media-container");
    }
    const gate = workflow.jobs["lint-typecheck-test"]!;
    expect(gate.needs).toEqual(expect.arrayContaining(["lint", "build-checks", "typecheck", "test-packages", "test-web", "test-media-container"]));
    expect(gate.if).toBe("always()");
    expect(gate.steps).toContainEqual({
      name: "Every lint, typecheck and test job passed",
      env: { RESULTS: "${{ toJSON(needs.*.result) }}" },
      run: `echo "$RESULTS" | jq -e 'all(.[]; . == "success")'`,
    });
    expect(changesConsumerConditions(workflow.jobs)).toEqual([]);
    for (const name of ["test-media-container", "lint-typecheck-test", "docker", "publish-images"]) {
      const job = workflow.jobs[name]!;
      expect([undefined, false], name).toContain(job["continue-on-error"]);
      for (const step of job.steps ?? []) expect([undefined, false], name).toContain(step["continue-on-error"]);
    }
  });

  it.each(["success", "failure", "cancelled", "skipped"])("aggregates media result %s without bypassing failure", (mediaResult) => {
    const run = workflow.jobs["lint-typecheck-test"]!.steps![0]!.run!;
    let passed = true;
    try {
      execFileSync("sh", ["-c", run], {
        env: { ...process.env, RESULTS: JSON.stringify(["success", mediaResult]) },
        stdio: "pipe",
      });
    } catch {
      passed = false;
    }
    expect(passed).toBe(mediaResult === "success");
  });

  it("detects removal of the media dependency from the real workflow", () => {
    const jobs = structuredClone(workflow.jobs);
    const gate = jobs["lint-typecheck-test"]!;
    gate.needs = (typeof gate.needs === "string" ? [gate.needs] : gate.needs ?? []).filter((name) => name !== "test-media-container");
    for (const job of ["lint-typecheck-test", "docker", "publish-images"]) {
      expect([...ancestors(jobs, job)], job).not.toContain("test-media-container");
    }
  });

  it.each(["always()", "failure()", "cancelled()", "!cancelled()"])("rejects replacing a consumer condition with %s", (condition) => {
    for (const name of ["docker", "publish-images"]) {
      const jobs = structuredClone(workflow.jobs);
      jobs[name]!.if = condition;
      expect(changesConsumerConditions(jobs)).toContain(name);
    }
  });
});
