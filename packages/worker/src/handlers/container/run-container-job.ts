// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Run one mini-tool container job (inner#888 §8.1).
 *
 * The job's id, class, deadline and output keys are written to the task's
 * `container_job` step before the first submission, so a retried attempt
 * submits the same job and reads the same keys: nothing runs twice and no
 * second set of outputs is written. A done report is filed output by output
 * through the same report handler every upload goes through, and the run is
 * charged for the seconds the report says it used.
 */

import { installedCloud, env, getMiniToolsConfig, getNodeTaskConfig, getWorkerConfig, logger } from "@breatic/core";
import {
  containerCostUsd,
  createUsageRecorder,
  creditsForUsd,
  deploymentCloud,
  ingestReportService,
  openContainerOutputs,
  upstreamStepRepo,
} from "@breatic/domain";
import {
  readMiniToolJob,
  assertBeforeDeadline,
  untilDeadline,
  untilDeadlineIfAhead,
  submitMiniToolJob,
  UploadHttpError,
  type CompletionWaiter,
  type ContainerUsage,
  type MiniToolJobOutput,
  type MiniToolJobReport,
} from "@breatic/shared";
import {
  outputsOf,
  type ContainerOp,
  type MiniToolSpec,
  type TransparentVideoContainer,
} from "@breatic/shared/mini-tools";

import { planReadUntil, planReportingEnd } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { storedAsOutput } from "@worker/handlers/persisted-output.js";
import { noteSideEffects } from "@worker/handlers/side-effects.js";
import type { PersistedOutput } from "@worker/handlers/persisted-output.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";

/** A container run that ended without its outputs, or whose call to the ingest Worker failed; the message is the row's cause code. */
export class ContainerJobFailed extends Error {
  /**
   * A failed run, named by the cause code its task row shows.
   * @param reason - The cause code the task row holds.
   */
  constructor(readonly reason: string) {
    super(reason);
    this.name = "ContainerJobFailed";
  }
}

/** A report of a job that ended, done or failed. */
type EndedReport = Extract<MiniToolJobReport, { state: "done" | "failed" }>;

/** What the step keeps so a retry finds the same job. */
interface StoredJob {
  jobId: string;
  containerClass: string;
  deadlineAt: number;
  outputs: MiniToolJobOutput[];
}

/** One run's inputs. */
export interface ContainerRunInput {
  taskId: string;
  userId: string;
  projectId: string;
  params: Record<string, unknown>;
  sourceKey: string;
  /**
   * The stored objects read after the source, in order: a join's further
   * clips (inner#1825 §6.4). A job queued before joins carries none.
   */
  extraKeys?: string[];
  /** When the task runs out: the job is opened with it. */
  deadlineAt: number;
  /** The task's own queue job, which the job's completion message wakes. */
  waiter: CompletionWaiter;
}

/**
 * The job a step already holds.
 * @param output - The step's output.
 * @returns The job, or null when none was opened yet.
 */
function storedJob(output: Record<string, unknown>): StoredJob | null {
  const job = output as Partial<StoredJob>;
  return typeof job.jobId === "string" &&
    typeof job.containerClass === "string" &&
    typeof job.deadlineAt === "number" &&
    Array.isArray(job.outputs)
    ? (job as StoredJob)
    : null;
}

/**
 * Find this task's job, or open it: the deadline and the output keys are
 * fixed once, on the first attempt. The deadline is the one the task's rows
 * on the canvas run out at, so the job and the row end together.
 * @param spec - The tool.
 * @param op - Its operation.
 * @param input - The run.
 * @returns The step's id and the job.
 * @throws {ContainerJobFailed} When an earlier attempt already failed the step.
 * @throws {Error} When the task has no container step.
 */
async function jobFor(spec: MiniToolSpec, op: ContainerOp, input: ContainerRunInput): Promise<{ stepId: string; job: StoredJob }> {
  // Admission froze a transparent video run's class and output format into its params (inner#2261), and the class alone of
  // an opaque adjust of an HDR source (inner#1615); a run without them keeps its op's class and MP4.
  const containerClass = typeof input.params.container_class === "string" ? input.params.container_class : getMiniToolsConfig().ops[op].container_class;
  const format: TransparentVideoContainer | undefined = input.params.output_format === "webm" || input.params.output_format === "mov" ? input.params.output_format : undefined;
  const [step] = await upstreamStepRepo.ensureSteps(input.taskId, [
    { kind: "container_job", endpoint: containerClass, itemIndex: null },
  ]);
  if (!step) throw new Error(`task ${input.taskId} has no container step`);
  if (step.status === "failed") {
    const kept = step.output.error;
    throw new ContainerJobFailed(typeof kept === "string" ? kept : "tool_failed");
  }
  const held = storedJob(step.output);
  if (held) return { stepId: step.id, job: held };
  const { deadlineAt } = input;
  const job: StoredJob = {
    jobId: `task:${input.taskId}`,
    containerClass,
    deadlineAt,
    outputs: await openContainerOutputs({
      projectId: input.projectId,
      actingUserId: input.userId,
      taskId: input.taskId,
      deadlineAt,
      outputs: outputsOf(spec, input.params).map((output) => (format === undefined ? output : { ...output, container: format })),
    }),
  };
  await upstreamStepRepo.recordInline(step.id, { ...job }, 0);
  return { stepId: step.id, job };
}

/**
 * Read the job once, submitting it when its class holds none. A read or a
 * submit that fails was sent three times by the transport already, so the run
 * fails now and spends none of the queue's attempts; the user starts it again.
 * A 503 to the submit is the ingest service refusing it, a container that
 * could not start among the reasons; the ingest service logs which one.
 * @param op - The operation.
 * @param input - The run.
 * @param job - The job.
 * @returns The report of a job that ended.
 * @throws {StillRunning} When the job is still going, until the final check.
 * @throws {DeadlinePassed} When the deadline has passed with the job still going.
 * @throws {ContainerJobFailed} When a call to the ingest Worker failed.
 */
async function checkJob(op: ContainerOp, input: ContainerRunInput, job: StoredJob): Promise<EndedReport> {
  // The job's own deadline and the room for its last report bound the submission (inner#1367). The read of what ingest
  // holds starts no new work, so it is never cut at that window's end (`planReadUntil`).
  const endsAt = planReportingEnd(job.deadlineAt);
  const bound = untilDeadlineIfAhead(endsAt);
  let report: MiniToolJobReport | null;
  try {
    report = await readMiniToolJob(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, job.containerClass, job.jobId, untilDeadline(planReadUntil(job.deadlineAt)));
  } catch (err) {
    logger.error({ err, taskId: input.taskId, jobId: job.jobId }, "mini_tool_job_read_failed");
    throw new ContainerJobFailed("internal");
  }
  if (report === null) {
    try {
      report = await submitMiniToolJob(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, {
        jobId: job.jobId,
        containerClass: job.containerClass,
        deadlineAt: job.deadlineAt,
        budgetMs: getNodeTaskConfig().default_budget_ms,
        op,
        params: input.params,
        input: { storageKey: input.sourceKey },
        ...(input.extraKeys !== undefined && { extra: input.extraKeys.map((storageKey) => ({ storageKey })) }),
        outputs: job.outputs,
        waiter: input.waiter,
        retentionMs: getWorkerConfig().completion_retention_ms,
      }, bound);
    } catch (err) {
      const status = err instanceof UploadHttpError ? err.status : null;
      logger.error({ err, taskId: input.taskId, jobId: job.jobId, status }, "mini_tool_job_submit_failed");
      throw new ContainerJobFailed("internal");
    }
  }
  if (report.state === "done" || report.state === "failed") return report;
  // The Durable Object ends the job at its deadline; `report_grace_ms` leaves room for
  // its report to land. A job still going after that ran out of time, which
  // settles as expired like any other task (inner#1367).
  assertBeforeDeadline(endsAt);
  throw new StillRunning(resumeAtFor(endsAt, Date.now()));
}

/**
 * Write the run's one usage row and return what it would cost in credits.
 * @param input - The run.
 * @param op - The operation.
 * @param containerClass - The class it ran in.
 * @param usage - What the container measured.
 * @returns The credits the run costs.
 */
async function recordUsage(input: ContainerRunInput, op: ContainerOp, containerClass: string, usage: ContainerUsage): Promise<number> {
  const config = getMiniToolsConfig();
  const size = config.classes[containerClass];
  if (!size) throw new Error(`container class ${containerClass} is not in config/mini-tools.yaml`);
  const cloud = env.CLOUD_PROVIDER;
  // Without its CPU time a run is billed on an estimate where the cloud bills
  // the CPU it used (wall time times the class's vCPUs), which is worth an alert.
  if (usage.cpuUsec === null && deploymentCloud().estimatesMissingCpu) {
    logger.error({ taskId: input.taskId, op, containerClass, wallMs: usage.wallMs }, "container_cpu_usage_missing");
  }
  const costUsd = containerCostUsd(usage, size, config.prices);
  const recorder = createUsageRecorder({
    operationKey: `task:${input.taskId}`,
    feature: "mini_tool",
    actorUserId: input.userId,
    projectId: input.projectId,
    onMissingCost: (row) => logger.error({ row, taskId: input.taskId }, "agent_usage_cost_missing"),
  });
  recorder.recordServiceCall({
    source: "container",
    service: `${installedCloud(cloud).containerServicePrefix}:${op}`,
    provider: cloud,
    requests: 1,
    costUsd,
    costSource: "computed",
  });
  await recorder.settle();
  return creditsForUsd(costUsd, env.CREDIT_MULTIPLIER);
}

/**
 * Run one container tool on the task's source.
 * @param spec - The tool.
 * @param op - Its operation.
 * @param input - The run.
 * @returns The stored outputs, in output order, and the credits to charge.
 * @throws {StillRunning} When the job is still going.
 * @throws {ContainerJobFailed} When the job failed, an output was refused, or a call to the ingest Worker failed after
 *   the transport's sends.
 * @throws {DeadlinePassed} When the deadline and the grace for its last report have passed with the job still going.
 */
export async function runContainerJob(
  spec: MiniToolSpec,
  op: ContainerOp,
  input: ContainerRunInput,
): Promise<[Record<string, unknown>, number]> {
  const { stepId, job } = await jobFor(spec, op, input);
  const report = await checkJob(op, input, job);
  if (report.state === "failed") {
    // A failed run is not charged; its row is still written, to reconcile the bill.
    if (report.usage) await recordUsage(input, op, job.containerClass, report.usage);
    await upstreamStepRepo.markFailed(stepId, report.reason);
    throw new ContainerJobFailed(report.reason);
  }

  const outputs: PersistedOutput[] = [];
  for (const written of job.outputs) {
    const measured = report.outputs.find((output) => output.storageKey === written.storageKey);
    if (!measured) throw new ContainerJobFailed("tool_failed");
    const outcome = await ingestReportService.applyIngestReport({ ...measured, outcome: "completed" });
    noteSideEffects(outcome, { taskId: input.taskId, key: measured.storageKey });
    if (outcome.status !== "registered" && outcome.status !== "already_registered") {
      await recordUsage(input, op, job.containerClass, report.usage);
      throw new ContainerJobFailed(outcome.status === "rejected" ? outcome.reason : "internal");
    }
    outputs.push(
      storedAsOutput({
        fileUrl: outcome.fileUrl,
        coverUrl: outcome.coverUrl,
        width: outcome.width,
        height: outcome.height,
        durationSeconds: outcome.durationSeconds,
        mimeType: outcome.mimeType,
        sizeBytes: outcome.sizeBytes,
        assetId: outcome.assetId,
        kind: outcome.kind,
      }),
    );
  }
  const credits = await recordUsage(input, op, job.containerClass, report.usage);
  await upstreamStepRepo.markDone(stepId, { state: "done" });
  return [{ outputs, cost: 0 }, credits];
}
