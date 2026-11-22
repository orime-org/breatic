// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the Workflows platform itself does with the three calls the keyed
 * routes (`workflows/routes.ts`) build on, read off real bindings in workerd
 * rather than the stand-in the route tests use (`helpers/fake-workflow.ts`):
 * - `get` of an id no instance has throws, and the message names
 *   `instance.not_found`, which is the text `notFound()` in the routes matches;
 * - `restart({ from: { name } })` reruns that step and the steps after it, and
 *   keeps the result of the steps before it;
 * - `terminate()` ends a running instance, and throws for one that has already
 *   ended, which the terminate route answers as done.
 *
 * Restart and terminate are watched on a probe Workflow that counts the runs
 * of each step (`helpers/probe-workflow.ts`); `get` is asked of ours.
 */

import { env, introspectWorkflowInstance } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { PROBE_STEPS, runCount, type ProbeParams } from "./helpers/probe-workflow.js";

/** An instance as the routes use it, restart options included. */
interface Instance {
  status(): Promise<{ status: string }>;
  restart(options?: { from: { name: string } }): Promise<void>;
  terminate(): Promise<void>;
}

/** The probe's binding, which only the test config declares. */
const probe = (env as unknown as { PROBE_WORKFLOW: Workflow<ProbeParams> }).PROBE_WORKFLOW;

/**
 * How many times each probe step of an instance has run.
 * @param id - The instance.
 * @returns The counts by step.
 */
async function runs(id: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const name of PROBE_STEPS) counts[name] = await runCount(env.BUCKET, id, name);
  return counts;
}

/**
 * Wait until an instance reports a status.
 * @param instance - The instance.
 * @param status - The status to wait for.
 */
async function reaches(instance: Instance, status: string): Promise<void> {
  await vi.waitFor(async () => expect((await instance.status()).status).toBe(status), { timeout: 10_000, interval: 50 });
}

describe("get", () => {
  it("throws an error naming instance.not_found for an id no instance has", async () => {
    const id = `up_${"0".repeat(40)}`;

    await expect(env.UPLOAD_FINISH_WORKFLOW.get(id)).rejects.toThrow("instance.not_found");
  });
});

describe("restart from a named step", () => {
  it("reruns that step and the ones after it, and not the ones before", async () => {
    const id = crypto.randomUUID();
    const introspector = await introspectWorkflowInstance(probe, id);
    try {
      await probe.create({ id, params: { fail: true } });
      await introspector.waitForStatus("errored");
      expect(await runs(id)).toEqual({ first: 1, second: 1, third: 0 });

      const instance = (await probe.get(id)) as unknown as Instance;
      await instance.restart({ from: { name: "second" } });
      await reaches(instance, "complete");

      expect(await runs(id)).toEqual({ first: 1, second: 2, third: 1 });
      // An instance that completed has ended: terminating it throws too.
      await expect(instance.terminate()).rejects.toThrow();
    } finally {
      await introspector.dispose();
    }
  });
});

describe("terminate", () => {
  it("ends a running instance, and throws once the instance has ended", async () => {
    const id = crypto.randomUUID();
    await probe.create({ id, params: { hold: true } });
    const instance = (await probe.get(id)) as unknown as Instance;
    await vi.waitFor(async () => expect(await runCount(env.BUCKET, id, "first")).toBe(1), { timeout: 10_000, interval: 50 });
    expect(["running", "waiting"]).toContain((await instance.status()).status);

    await instance.terminate();
    await reaches(instance, "terminated");

    await expect(instance.terminate()).rejects.toThrow();
    expect(await runs(id)).toEqual({ first: 1, second: 0, third: 0 });
  });
});
