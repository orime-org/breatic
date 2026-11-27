// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.4 中间对象 key row, the run side: `endRun` also registers for reclaim the object of every
 * model step that has `returned` and has no `done` result (the eraser's `generate` result, a VACE window's result, at
 * `stepObjectKey(stepKey, stepId)`, a key that ends with `:<stepId>`), in the run's terminal transaction, beside the
 * running chunks it already registers.
 *
 * Real PostgreSQL with the seeded execution of execution-lifecycle-fixtures.ts; ended through
 * `failMiniToolExecutionAdmission` and through `endMiniToolExecutionOutsideRun` (via `runningSlotService.failTask`).
 */
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createPgClient, initCore, loadLocales } from "@breatic/core";
import { miniToolExecutionService, runningSlotService } from "@domain/index.js";
import { seedExecution, type ExecutionFixture } from "./execution-lifecycle-fixtures.js";
import { endedModelStep } from "./model-step-fixtures.js";

let pg: ReturnType<typeof createPgClient>;
beforeAll(() => {
  initCore({ ...process.env, PAYMENT_ENABLED: "false", CREDIT_MULTIPLIER: "1" }); loadLocales();
  pg = createPgClient(inject("DATABASE_URL"), { name: "execution-model-step-reclaim", max: 4 });
});
afterAll(async () => { await pg.end(); initCore(process.env); });

/**
 * The derived reclaim rows of a model step's object, whatever its step key.
 * @param stepId - The step.
 * @returns Their keys.
 * @throws {Error} On a fixture SQL failure.
 */
async function queuedFor(stepId: string): Promise<string[]> {
  return (await pg<{ storage_key: string }[]>`SELECT storage_key FROM storage_reclaim_queue WHERE kind='derived' AND storage_key LIKE ${`%:${stepId}`}`).map((row) => row.storage_key);
}

/** The two ways a run ends outside its worker's own commit. */
const ENDS = {
  admission: (f: ExecutionFixture): Promise<unknown> => miniToolExecutionService.failMiniToolExecutionAdmission(f.taskId, { code: "mini_tool_failed", message: "tool_failed" }),
  outside: (f: ExecutionFixture): Promise<unknown> => runningSlotService.failTask(f.taskId, "internal"),
} as const;

describe("a run's terminal write reclaims returned model step objects (§12.4)", () => {
  it.each(Object.keys(ENDS) as (keyof typeof ENDS)[])("registers the object of a returned step with no done result when the run ends through %s", async (end) => {
    const f = await seedExecution(pg, "running");
    const returned = await endedModelStep(pg, f, [{ state: "known", usd: 0.1, source: "billing" }], 0, "bria-video-eraser-mask");
    await ENDS[end](f);
    expect(await queuedFor(returned.stepId)).toHaveLength(1);
  });

  it("queues each object once when the terminal write is repeated", async () => {
    const f = await seedExecution(pg, "running");
    const returned = await endedModelStep(pg, f, [], 0, "bria-video-eraser-mask");
    await ENDS.admission(f);
    await ENDS.admission(f);
    expect(await queuedFor(returned.stepId)).toHaveLength(1);
  });
});
