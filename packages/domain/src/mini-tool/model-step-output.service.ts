// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a planned tool's model step gets from the ft_ instance that pulled its returned link (inner#2048; ingest completion
 * design 4.15, state table F15): the pull loop hands the instance's `fetch_finished` message here, and so does a pickup that
 * read the complete instance at its final check. Everything is judged and written under the task row lock: a run no longer
 * pending or running takes nothing (its end already released its pins and registered the step's object for reclaim), a
 * message whose object is not this step's takes nothing, and the first result stands.
 *
 * - `derived`: an intermediate object at `modelStepObjectKey(itemIndex, stepId)`; done is recorded and pinned on the run,
 *   a refusal or failure is recorded failed with the object retired.
 * - `staged`: a removal's product, pulled into the grant its generate step opened before the send; a report
 *   `ingestReportRefusal` accepts is staged on the step for the commit point to register, nothing registered here.
 */
import { z } from "zod";
import { db } from "@breatic/core";
import type { CompletionMessage, ModelStepOutput } from "@breatic/shared";
import { ingestReportRefusal } from "@domain/asset/ingest-report.service.js";
import { modelStepObjectKey } from "@domain/mini-tool/execution.service.js";
import { storeMiniToolStepResult } from "@domain/mini-tool/upstream-step.service.js";
import { miniToolStepStateSchema } from "@domain/mini-tool/upstream-step.types.js";
import * as taskRepo from "@domain/task/task.repo.js";
import * as stepRepo from "@domain/task/upstreamStep.repo.js";

/** A fetch_finished message that names the model step it landed on. */
export type ModelStepOutputMessage = Extract<CompletionMessage, { kind: "fetch_finished" }> & { stepOutput: ModelStepOutput };

/** What the write did: the step written done or failed, or why nothing was written. */
export type ModelStepOutputOutcome = { outcome: "done" | "failed" | "run_ended" | "not_its_step" | "has_result" };

/** Where a removal's grant and its staged report sit on its generate step (written by the worker's removal runner). */
const OUTPUT_GRANT = "removeBgOutput";
const OUTPUT_REPORT = "removeBgReport";

const objectResult = z.strictObject({ stepKey: z.string().min(1), object: z.string().min(1), providerURL: z.url() });
const parser = { kind: "generate" as const, parse: (value: unknown): z.infer<typeof objectResult> => objectResult.parse(value) };

/**
 * The step key a model step's result is recorded under, as the worker names its steps: a tracking analysis tracks its
 * forward clip as item 0 and its reverse clip as item 1, a planned run calls its models `generate:<itemIndex>`.
 * @param taskType - The run's task type.
 * @param itemIndex - The step's item index.
 * @returns The step key.
 * @throws {never} Never.
 */
function stepKeyOf(taskType: string, itemIndex: number | null): string {
  if (taskType === "mini_tool_analysis") return itemIndex === 1 ? "track:rev" : "track:fwd";
  return `generate:${itemIndex ?? 0}`;
}

/**
 * Write what the ft_ instance pulling a model step's returned link concluded onto that step.
 * @param message - The instance's message.
 * @returns What was written, or why nothing was.
 * @throws {Error} When the database write fails, so the pull loop tries the message again.
 */
export async function recordModelStepOutput(message: ModelStepOutputMessage): Promise<ModelStepOutputOutcome> {
  const { kind, taskId, stepId } = message.stepOutput;
  return db.transaction(async (tx): Promise<ModelStepOutputOutcome> => {
    const task = await taskRepo.lockMiniToolConsumptionTask(taskId, tx);
    if (task === null || (task.status !== "pending" && task.status !== "running")) return { outcome: "run_ended" };
    const step = await stepRepo.getStepForConsumption(taskId, stepId, tx);
    if (step === null || step.kind !== "generate") return { outcome: "not_its_step" };
    const link = (step.output.providerReturn as { link?: unknown } | undefined)?.link;
    const grant = step.output[OUTPUT_GRANT] as { storageKey?: unknown } | undefined;
    const expected = kind === "derived" ? modelStepObjectKey(step.itemIndex, step.id) : grant?.storageKey;
    if (typeof link !== "string" || message.objectId !== expected) return { outcome: "not_its_step" };
    const state = step.output.miniToolStep === undefined ? null : miniToolStepStateSchema.parse(step.output.miniToolStep);
    if (state !== null && state.result !== null) return { outcome: "has_result" };

    const object = message.objectId;
    const base = { taskId, stepId, identity: { kind: "provider" as const, stepId }, result: { stepKey: stepKeyOf(task.taskType, step.itemIndex), object, providerURL: link } };
    let written: Awaited<ReturnType<typeof storeMiniToolStepResult>>;
    let outcome: "done" | "failed";
    if (message.status !== "done" || message.report === undefined) {
      outcome = "failed";
      written = await storeMiniToolStepResult({ ...base, outcome, error: { code: "failed", message: "tool_failed" },
        ...(kind === "derived" && { presentation: { retire: [object] } }) }, parser, tx);
    } else if (kind === "derived") {
      outcome = "done";
      written = await storeMiniToolStepResult({ ...base, outcome, presentation: { pin: [object] } }, parser, tx);
    } else {
      // A written output refused for its size is the run's final failure, never pulled again (frames-split §7.19).
      const refused = ingestReportRefusal(message.report.sizeBytes);
      outcome = refused === null ? "done" : "failed";
      if (refused === null) await stepRepo.mergeStepOutput(taskId, stepId, { [OUTPUT_REPORT]: message.report }, tx);
      written = await storeMiniToolStepResult(refused === null ? { ...base, outcome } : { ...base, outcome, error: { code: refused, message: refused } }, parser, tx);
    }
    if (written instanceof Error) throw written;
    return { outcome };
  });
}
