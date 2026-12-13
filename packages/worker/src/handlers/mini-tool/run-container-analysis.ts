// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { getMiniToolsConfig, logger } from "@breatic/core";
import { miniToolPeopleAnalysis, miniToolSceneAnalysis, openContainerOutputs, upstreamStepRepo, type miniToolAnalysisService } from "@breatic/domain";
import {
  assertBeforeDeadline, DeadlinePassed, MINI_TOOL_JOB_MAX_OUTPUTS, miniToolPlanJobRequestSchema, type MiniToolPlanJobRequest, type MiniToolPlanRecipe,
} from "@breatic/shared";
import { chunkVideoOutputs, miniToolAnalysisRecordSchema, type MiniToolAnalysisResult } from "@breatic/shared/mini-tools";
import { originalInputOf, peopleRecipeOf, sceneCutsRecipeOf, toolInputOf } from "@worker/handlers/video-presentation-recipes.js";
import { ContainerJobFailed } from "@worker/handlers/container/run-container-job.js";
import { advanceRegisteredMiniToolPlanJob, type RegisteredMiniToolPlanJob } from "@worker/handlers/mini-tool/registered-plan-job.js";
import { planCompletion, planReadUntil } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { readMiniToolAnalysisJson } from "@worker/handlers/mini-tool/read-analysis-json.js";

/** SQL owns the original source, accepted inputs and notification context. */
type Execution = miniToolAnalysisService.MiniToolAnalysisExecution;
/** A stored task-owned descriptor retains its actual position and original endpoint. */
type Step = Awaited<ReturnType<typeof upstreamStepRepo.listSteps>>[number];
/** Each analysis recipe names its original output index and output modality. */
export interface AnalysisOutput { outputIndex: number; modality: "text" | "image"; recipe: MiniToolPlanRecipe }
/** The original step supplies cached JSON while its job supplies live canonical rows. */
export interface AnalysisJob { step: Step; job: RegisteredMiniToolPlanJob }

/**
 * Restore a saved plan or open one new original job within the unchanged deadline.
 * @param execution - The SQL-owned accepted analysis.
 * @param deadlineAt - The original computation deadline.
 * @param position - The stable step and container chunk position.
 * @param outputs - The complete ordered recipes for this chunk, built only when the step has no stored request.
 * @param initial - The first job's frozen runtime policy for subsequent chunks.
 * @param inputs - The job's inputs, built only when the step has no stored request; the source when absent.
 * @returns The original owning step and registered terminal job.
 * @throws {ContainerJobFailed} When the job failed for good.
 * @throws {DeadlinePassed} When the deadline passed before a new job could open, or ingest ended the job at it.
 * @throws {Error} When preparation, persistence, progress or registration fails.
 */
export async function advanceAnalysisJob(
  execution: Execution, deadlineAt: number, position: number, outputs: () => Promise<readonly AnalysisOutput[]>, initial?: MiniToolPlanJobRequest,
  inputs?: () => Promise<MiniToolPlanJobRequest["inputs"]>,
): Promise<AnalysisJob> {
  const { context, record, params } = execution;
  const steps = await upstreamStepRepo.listSteps(context.taskId);
  let step = steps.find((entry) => entry.position === position);
  let request: MiniToolPlanJobRequest;
  if (step?.output.miniToolPlanJob !== undefined) {
    request = miniToolPlanJobRequestSchema.parse(step.output.miniToolPlanJob);
  } else {
    assertBeforeDeadline(deadlineAt);
    const planned = await outputs();
    const configuration = initial === undefined ? getMiniToolsConfig() : undefined;
    const containerClass = step?.endpoint ?? initial?.containerClass ?? configuration!.analyses[record.kind].container_class;
    const limits = initial?.limits ?? configuration!.plan_limits;
    if (step === undefined) {
      const prefix = steps.map(({ kind, endpoint, itemIndex }) => ({ kind, endpoint, itemIndex }));
      if (prefix.length !== position) throw new Error("Analysis steps require their complete original prefix");
      const stored = await upstreamStepRepo.ensureSteps(context.taskId, [...prefix,
        { kind: "container_job", endpoint: containerClass, itemIndex: position }]);
      step = stored.find((entry) => entry.position === position);
    }
    if (step === undefined || step.kind !== "container_job") throw new Error("Analysis has no original container step");
    assertBeforeDeadline(deadlineAt);
    const grants = await openContainerOutputs({
      projectId: context.projectId, actingUserId: context.userId, taskId: context.taskId, deadlineAt,
      outputs: planned.map((output) => ({ modality: output.modality, namePrefix: "ANALYSIS" })),
    });
    assertBeforeDeadline(deadlineAt);
    if (grants.length !== planned.length) throw new Error("Analysis outputs require their complete upload grants");
    request = miniToolPlanJobRequestSchema.parse({
      schemaVersion: 2, jobId: `task:${context.taskId}/chunk:${position}`, containerClass, deadlineAt, limits, ...planCompletion("tasks", context.taskId),
      inputs: inputs === undefined ? [{ inputId: record.binding.assetId, storageKey: params.sourceKey }] : await inputs(),
      outputs: planned.map((output, index) => ({ ...grants[index], outputIndex: output.outputIndex, recipe: output.recipe })),
    });
  }
  if (step.kind !== "container_job" || step.endpoint !== request.containerClass) throw new Error("Analysis plan differs from its original container step");
  const job = await advanceRegisteredMiniToolPlanJob({
    taskId: context.taskId, stepId: step.id, chunkIndex: position,
    // Who pays is the payer admission froze (frames-split §5.5 configuration row), never decided again here.
    chargeTo: params.analysis.chargeTo, request,
  });
  // A job ingest ended at the deadline is the analysis running out of time, as a deadline passed here is.
  if (job.report.state === "failed") throw job.report.reason === "expired" ? new DeadlinePassed() : new ContainerJobFailed(job.report.reason);
  return { step, job };
}

/**
 * Reuse an owned JSON value or read its canonical registered object. Reading a registered result starts no new work, so a
 * pickup after the deadline still reads it and hands it to the user (`planReadUntil`, as a run reads its finished jobs).
 * @param analysis - The original step and its registered outputs.
 * @param outputIndex - The original JSON output identity.
 * @returns The original JSON for subsequent owned content validation.
 * @throws {ContainerJobFailed} When the registered JSON cannot be read.
 * @throws {Error} When registration or cache persistence fails.
 */
async function analysisJson(analysis: AnalysisJob, outputIndex: number): Promise<unknown> {
  const registered = analysis.job.assets.find((entry) => entry.outputIndex === outputIndex);
  if (registered === undefined) throw new Error("Analysis JSON has no canonical registered output");
  const key = `miniToolAnalysisJson:${outputIndex}`;
  if (Object.hasOwn(analysis.step.output, key)) {
    if (analysis.step.output[`miniToolAsset:${outputIndex}`] !== registered.asset.id) {
      throw new Error("Cached analysis JSON differs from its original registered output");
    }
    return analysis.step.output[key];
  }
  let read: Awaited<ReturnType<typeof readMiniToolAnalysisJson>>;
  try {
    read = await readMiniToolAnalysisJson(registered.asset.id, planReadUntil(analysis.job.request.deadlineAt));
  } catch (err) {
    // The read already had the transport's three sends; the analysis fails and the user starts it again.
    logger.error({ err, ctx: { stepId: analysis.step.id, jobId: analysis.job.request.jobId, assetId: registered.asset.id } }, "mini_tool_analysis_json_read_failed");
    throw new ContainerJobFailed("internal");
  }
  await upstreamStepRepo.recordInline(analysis.step.id, { [key]: read.json }, 0);
  return read.json;
}

/**
 * The people recipe a stored people job carries (the anchor's grid frame and PNG target).
 * @param job - The people job.
 * @returns Its recipe.
 * @throws {Error} When the job is not a people job.
 */
function peopleRecipe(job: RegisteredMiniToolPlanJob): Extract<MiniToolPlanRecipe, { kind: "people" }> {
  const recipe = job.request.outputs[0]?.recipe;
  if (recipe?.kind !== "people") throw new Error("People analysis requires its people recipe on the anchor frame");
  return recipe;
}

/**
 * A people analysis (execution design §9.1, §13.4): one job detects on the anchor's grid frame of the original, then the
 * thumbnails are cropped from that frame in jobs of at most `MINI_TOOL_JOB_MAX_OUTPUTS`; an empty detection opens none.
 * @param execution - The original SQL-owned execution identity, source and context.
 * @param deadlineAt - The task's unchanged computation deadline.
 * @returns The people result.
 * @throws {Error} When an original step, artifact or the candidates cannot be completed.
 */
async function runPeopleAnalysis(execution: Execution, deadlineAt: number): Promise<MiniToolAnalysisResult> {
  const record = miniToolAnalysisRecordSchema.parse(execution.record);
  const input = record.analysisInput;
  if (input.kind !== "people") throw new Error("A people analysis requires its people input");
  const version = execution.params.analysis.presentations.source;
  const { sourceKey } = execution.params;
  // The anchor and its thumbnails read the original under the binding's id, the source the people assembly checks.
  const original = originalInputOf(version, sourceKey, record.binding.assetId);
  const initial = await advanceAnalysisJob(execution, deadlineAt, 0, () => Promise.resolve([
    { outputIndex: 0, modality: "text", recipe: peopleRecipeOf(version, original, input.anchor.frameIndex, input.profile) },
  ]));
  const anchor = peopleRecipe(initial.job);
  const observations = miniToolPeopleAnalysis.readMiniToolDisplayPeople(record, await analysisJson(initial, 0), anchor.target);
  const jobs: RegisteredMiniToolPlanJob[] = [];
  for (const [index, candidates] of chunkVideoOutputs(observations.candidates, MINI_TOOL_JOB_MAX_OUTPUTS).entries()) {
    // Each crop is the stored anchor recipe's grid frame and PNG target, cropped in the display geometry the detector measured.
    const outputs: AnalysisOutput[] = candidates.map((candidate) => ({
      outputIndex: candidate.detectionIndex, modality: "image", recipe: {
        kind: "frame", inputId: anchor.inputId, grid: anchor.grid, source: anchor.source, frameIndex: anchor.frameIndex, target: anchor.target,
        crop: { sourceWidth: observations.width, sourceHeight: observations.height, rect: candidate.pixelCrop },
      },
    }));
    jobs.push((await advanceAnalysisJob(execution, initial.job.request.deadlineAt, index + 1, () => Promise.resolve(outputs), initial.job.request)).job);
  }
  return miniToolPeopleAnalysis.assembleMiniToolPeopleAnalysis(record, sourceKey, observations, jobs);
}

/**
 * Advance the accepted analysis: a tracked mask through its own steps, people through the anchor and thumbnail jobs, scene
 * cuts through its original container step, every recipe on the frozen version's grid (§7.16, §7.17); scene cuts come back as
 * grid frame numbers (§7.17 scene_cuts row).
 * @param execution - The original SQL-owned execution identity, source and context.
 * @param deadlineAt - The task's unchanged computation deadline.
 * @returns The complete owned result after its registered dependencies are available.
 * @throws {Error} When an original step, artifact or analysis cannot be completed.
 */
export async function runMiniToolContainerAnalysis(execution: Execution, deadlineAt: number): Promise<MiniToolAnalysisResult> {
  const record = miniToolAnalysisRecordSchema.parse(execution.record);
  const input = record.analysisInput;
  // A tracked mask runs its own model and container steps (execution design §10.3); loaded here, as it builds on this module.
  if (input.kind === "tracked_mask") return (await import("@worker/handlers/mini-tool/run-tracked-mask.js")).runMiniToolTrackedMaskAnalysis(execution, deadlineAt);
  if (input.kind === "people") return runPeopleAnalysis(execution, deadlineAt);
  const version = execution.params.analysis.presentations.source;
  // The detector reads the range's grid frames from the tool source, bound under the binding's id (§7.17 scene_cuts row).
  const tool = toolInputOf(version, execution.params.sourceKey, record.binding.assetId);
  const initial = await advanceAnalysisJob(execution, deadlineAt, 0, () => Promise.resolve([
    { outputIndex: 0, modality: "text", recipe: sceneCutsRecipeOf(version, tool, input.range, input.profile) },
  ]), undefined, () => Promise.resolve(tool.inputs.slice(0, 1)));
  return miniToolSceneAnalysis.assembleMiniToolSceneAnalysis(record, await analysisJson(initial, 0), { fps: version.display.fps, frameCount: version.display.frameCount });
}
