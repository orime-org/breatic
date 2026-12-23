// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Steps every Workflow here shares (inner#2072 design 4.6): writing a message,
 * measuring what a finish stored, creating another instance under an id
 * computed from its key, and reading what a failed step said.
 */

import type { WorkflowStep } from "@ingest/platform/cloudflare/runtime-types.js";

import { workflowInstanceId, type CompletionWaiter, type IngestMeasurements, type StorageReport } from "@breatic/shared";
import { noteFailure } from "@ingest/error-monitoring.js";
import { isMedia } from "@ingest/media-read.js";
import type { BackgroundTasks, Outbox, PlatformEnv } from "@ingest/platform/types.js";
import { measureMedia } from "@ingest/stored-finish.js";
import { announce } from "@ingest/workflows/announce.js";

/**
 * What a run reads: the bindings, and the platform's object store, outboxes
 * and background tasks, which each branch hands in (inner#2181 design 3.1, 4.6).
 */
export type RunEnv = PlatformEnv & { outbox: Outbox; tasks: BackgroundTasks };

/** A message body as a Workflow writes it. */
export type MessageBody = { waiter?: CompletionWaiter; kind: string; status: string } & Record<string, unknown>;

/**
 * The retries of our own steps: one layer, three tries in all, as the
 * transport's three sends (root AGENTS.md#graceful-shutdown). R2 and container
 * calls resend nothing themselves, and Durable Object stubs are built with the
 * platform's retries off (`durable-stub.ts`), so this is the one layer. A step
 * that calls a vendor through provider, or reads a link through `httpRequest`,
 * is never retried here; the transport sends it.
 */
export const STEP_RETRIES = { limit: 2, delay: "5 seconds", backoff: "exponential" } as const;

/** The prefix a step's error message carries for a refusal no retry changes. */
const REFUSED = "refused:";
/** The prefix a step's error message carries for a failure our side may retry. */
const FAILED = "failed:";

/**
 * A refusal no retry changes. The Workflows engine tells one apart by its
 * name, `NonRetryableError`; this class lets the shared steps load on Node,
 * where `cloudflare:workflows` does not exist.
 */
class NonRetryable extends Error {
  /**
   * @param message - The refusal and its reason.
   */
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableError";
  }
}

/** The class a refusal is thrown as; the Cloudflare branch hands in the platform's own. */
let refusalClass: new (message: string) => Error = NonRetryable;

/**
 * Throw refusals as the platform's own class (`platform/cloudflare/workflow-errors.ts`
 * hands in `cloudflare:workflows`' `NonRetryableError`).
 * @param errorClass - The class.
 * @returns Nothing.
 */
export function useRefusalClass(errorClass: new (message: string) => Error): void {
  refusalClass = errorClass;
}

/**
 * A refusal no retry can change, naming its reason. The reason travels in the
 * message, which is what survives a step boundary.
 * @param reason - Why.
 * @returns The error to throw from a step.
 */
export function refusedError(reason: string): Error {
  return new refusalClass(`${REFUSED}${reason}`);
}

/**
 * A failure the platform retries, naming its reason.
 * @param reason - Why.
 * @returns The error to throw from a step.
 */
export function failedError(reason: string): Error {
  return new Error(`${FAILED}${reason}`);
}

/**
 * What a step that threw concluded.
 * @param err - What the step threw after its retries.
 * @param fallback - The reason for an error none of ours raised.
 * @returns The status and reason the message carries.
 */
export function conclusionOf(err: unknown, fallback: string): { status: "refused" | "failed"; reason: string } {
  const message = err instanceof Error ? err.message : String(err);
  const refused = message.indexOf(REFUSED);
  if (refused !== -1) return { status: "refused", reason: message.slice(refused + REFUSED.length).trim() };
  const failed = message.indexOf(FAILED);
  if (failed !== -1) return { status: "failed", reason: message.slice(failed + FAILED.length).trim() };
  return { status: "failed", reason: fallback };
}

/**
 * A deadline the given budget from now, fixed in a step of its own. Code
 * outside a step runs again on every replay, where the clock has moved on, so
 * a deadline read there would move out with each replay; the engine stores
 * this step's result and a replay reads it back.
 * @param step - The run's step API.
 * @param name - The step's name.
 * @param budgetMs - The budget, in ms.
 * @returns The deadline, in epoch ms.
 */
export function deadlineStep(step: WorkflowStep, name: string, budgetMs: number): Promise<number> {
  return step.do(name, async () => Date.now() + budgetMs);
}

/**
 * How long a step may run: what is left until the deadline it serves.
 * @param deadlineAt - The deadline, in epoch ms.
 * @returns The timeout in ms, at least one second.
 */
export function untilDeadline(deadlineAt: number): number {
  return Math.max(1_000, deadlineAt - Date.now());
}

/**
 * Write one message (design 4.6) under `instanceId:kind`. Nothing restarts an
 * instance, so the key is the same on every retry of the step and every replay
 * by the engine, and the outbox keeps one copy.
 * @param step - The run's step API.
 * @param env - The bindings.
 * @param message - What to write.
 * @param message.instanceId - The instance writing it.
 * @param message.body - The message body.
 * @param message.suffix - `""` for the first message, `"-2"` for the second.
 * @param message.retentionMs - How long the outbox keeps it unacknowledged.
 * @returns Nothing, once it is written.
 * @throws {Error} When the write still fails after three tries.
 */
export async function announceStep(
  step: WorkflowStep,
  env: RunEnv,
  message: { instanceId: string; body: MessageBody; suffix?: string; retentionMs?: number },
): Promise<void> {
  await step.do(`announce${message.suffix ?? ""}`, { retries: STEP_RETRIES }, async () => {
    await announce(env.outbox, {
      dedupeKey: `${message.instanceId}:${message.body.kind}`,
      body: message.body,
      ...(message.retentionMs !== undefined && { retentionMs: message.retentionMs }),
    });
  });
}

/**
 * The retention a message is written with, when the task named one.
 * @param params - The instance's params.
 * @param params.retentionMs - The retention.
 * @returns The field to spread.
 */
export function retention(params: { retentionMs?: number }): { retentionMs?: number } {
  return params.retentionMs === undefined ? {} : { retentionMs: params.retentionMs };
}

/** A Workflow binding as this Worker uses it. */
interface CreatesInstances<P> {
  createBatch(batch: { id: string; params: P }[]): Promise<unknown>;
}

/**
 * Whether the platform refused a create because the id already exists (10405).
 * @param err - What the create threw.
 * @returns True for 10405.
 */
export function alreadyExists(err: unknown): boolean {
  if (typeof err === "object" && err !== null && (err as { code?: unknown }).code === 10405) return true;
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("10405") || message.includes("already_exists");
}

/** A terminate the platform refused while the task still runs; a route answers 503. */
export class TaskNotEndedError extends Error {
  /**
   * @param id - The task.
   * @param status - What it was left in.
   * @param cause - What the platform threw.
   */
  constructor(id: string, status: string, cause: unknown) {
    super(`task ${id} is still ${status}`, { cause });
    this.name = "TaskNotEndedError";
  }
}

/** The statuses in which an instance has ended. */
export const ENDED: ReadonlySet<string> = new Set(["complete", "errored", "terminated"]);

/**
 * Whether the platform refused a lookup because no instance has the id
 * (`instance.not_found`); any other failure is the platform's, and the caller
 * handles it as a failed call.
 * @param err - What the lookup threw.
 * @returns True for not found.
 */
export function notFound(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("instance.not_found");
}

/**
 * Create one instance; an id that already exists counts as created, because
 * the id is computed from the work it does (design 4.6).
 * @param binding - The Workflow to create it in.
 * @param id - Its id.
 * @param params - Its params.
 * @returns Nothing, once it exists.
 * @throws {Error} When the platform refuses the create for any other reason.
 */
export async function createInstance<P>(binding: CreatesInstances<P>, id: string, params: P): Promise<void> {
  try {
    await binding.createBatch([{ id, params }]);
  } catch (err) {
    if (!alreadyExists(err)) throw err;
  }
}

/** What a finish sends about its object, before our services parse it. */
type MeasuredReport = IngestMeasurements & Pick<StorageReport, "storageKey" | "mediaRead">;

/**
 * Measure a stored object in a step of its own (inner#2379), so a container
 * that did not start is tried again on its own.
 * @param step - The run's step API.
 * @param env - The bindings.
 * @param object - The stored object, where its cover goes and its deadline.
 * @returns What the read found, or null when every try failed, which is written down here.
 */
export async function measured(
  step: WorkflowStep,
  env: RunEnv,
  object: Omit<Parameters<typeof measureMedia>[1], "lastTry">,
): Promise<Awaited<ReturnType<typeof measureMedia>> | null> {
  try {
    return await step.do("measure", { retries: STEP_RETRIES, timeout: untilDeadline(object.deadlineAt) }, (ctx) =>
      measureMedia(env, { ...object, lastTry: ctx.attempt > STEP_RETRIES.limit }),
    );
  } catch (err) {
    noteFailure("ingest_media_measure_failed", { storageKey: object.storageKey }, err);
    return null;
  }
}

/**
 * Read the numbers of what `finish` stored and cut its cover, apart from the
 * assembling and hashing: a read that fails leaves the upload done, saying so
 * in `mediaRead`. Numbers read without the cover are reported all the same.
 * @param step - The run's step API.
 * @param env - The bindings.
 * @param about - What to measure.
 * @param about.report - What `finish` answered.
 * @param about.coverKey - Where a cut frame goes, when the caller wants one.
 * @param about.deadlineAt - The task's deadline.
 * @returns The report, measured; as it was for an object that is no media.
 */
export async function measureStep(
  step: WorkflowStep,
  env: RunEnv,
  about: { report: MeasuredReport; coverKey?: string; deadlineAt: number },
): Promise<MeasuredReport> {
  const { report, coverKey, deadlineAt } = about;
  if (!isMedia(report.contentType)) return report;
  // The run that turned it upright sized the copy, unless its tools could not.
  if (report.upright != null) return { ...report, mediaRead: report.upright.width === null ? "failed" : "read" };
  const { storageKey, contentType } = report;
  const read = await measured(step, env, { storageKey, contentType, deadlineAt, ...(coverKey !== undefined && { coverKey }) });
  if (read === null) return { ...report, mediaRead: "failed" };
  return { ...report, ...read.media, cover: read.cover, contentType: read.contentType, mediaRead: read.coverMissed ? "failed" : "read" };
}

/** Audio types whose waveform is read beside them. */
export function isAudio(contentType: string): boolean {
  return contentType.startsWith("audio/");
}

/**
 * Start the waveform instance for a stored audio object. Best effort (design
 * 4.4, 4.6): a create that still fails after the platform's retries is
 * written down and the caller ends as it would have.
 * @param step - The run's step API.
 * @param env - The bindings.
 * @param audio - The stored audio object.
 * @param audio.storageKey - Its key.
 * @param audio.contentType - Its type.
 * @param audio.budgetMs - The budget its read is held to from its own start.
 * @returns Nothing.
 */
export async function startPeaksStep(
  step: WorkflowStep,
  env: RunEnv,
  audio: { storageKey: string; contentType: string; budgetMs: number },
): Promise<void> {
  try {
    await step.do("start-peaks", { retries: STEP_RETRIES }, async () => {
      await env.tasks.create(await workflowInstanceId("pk", audio.storageKey), "pk", audio);
    });
  } catch (err) {
    noteFailure("ingest_peaks_start_failed", { storageKey: audio.storageKey }, err);
  }
}
