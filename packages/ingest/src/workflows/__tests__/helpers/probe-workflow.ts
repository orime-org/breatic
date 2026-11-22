// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A Workflow that exists only for the tests, so the platform's own restart
 * and terminate can be watched on a real instance (`platform-workflow.test.ts`).
 *
 * Each step counts its runs in R2 under the instance id, which is how a test
 * tells which steps a restart ran again. `fail` makes `second` throw once,
 * with no retries, so the instance errors; `hold` makes the instance wait for
 * an event that never comes, so it stays running until it is terminated.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "@ingest/index.js";

/** What a test starts the probe with. */
export interface ProbeParams {
  fail?: boolean;
  hold?: boolean;
}

/** The steps the probe runs, in order. */
export const PROBE_STEPS = ["first", "second", "third"] as const;

/**
 * The R2 key a step's run count is kept under.
 * @param instanceId - The instance.
 * @param name - The step.
 * @returns The key.
 */
export function runCountKey(instanceId: string, name: string): string {
  return `probe-workflow/${instanceId}/${name}`;
}

/**
 * How many times a step of an instance has run.
 * @param bucket - Where the counts are kept.
 * @param instanceId - The instance.
 * @param name - The step.
 * @returns The count, 0 when it never ran.
 */
export async function runCount(bucket: R2Bucket, instanceId: string, name: string): Promise<number> {
  const object = await bucket.get(runCountKey(instanceId, name));
  return object === null ? 0 : Number(await object.text());
}

/** The probe itself. */
export class ProbeWorkflow extends WorkflowEntrypoint<Env, ProbeParams> {
  /**
   * Run the three steps, counting each run.
   * @param event - The params and the instance id.
   * @param step - The step API.
   * @returns The names of the steps, once all ran.
   * @throws {Error} From `second` on its first run when `fail` is set.
   */
  async run(event: Readonly<WorkflowEvent<ProbeParams>>, step: WorkflowStep): Promise<string[]> {
    const bucket = this.env.BUCKET;
    const id = event.instanceId;
    /**
     * Count one run of a step.
     * @param name - The step.
     * @returns How many times it has now run.
     */
    const count = async (name: string): Promise<number> => {
      const runs = (await runCount(bucket, id, name)) + 1;
      await bucket.put(runCountKey(id, name), String(runs));
      return runs;
    };
    await step.do("first", async () => count("first"));
    if (event.payload.hold === true) {
      await step.waitForEvent("hold", { type: "never-sent", timeout: "1 hour" });
    }
    await step.do("second", { retries: { limit: 0, delay: 0 } }, async () => {
      const runs = await count("second");
      if (event.payload.fail === true && runs === 1) throw new Error("second fails on its first run");
      return runs;
    });
    await step.do("third", async () => count("third"));
    return [...PROBE_STEPS];
  }
}
