// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Steps every Workflow here shares (#1532 design 4.6): writing a message in
 * two steps, creating another instance under an id computed from its key, and
 * reading what a failed step said.
 */

import type { WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";

import { workflowInstanceId, type CompletionWaiter } from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import { announce } from "@ingest/workflows/announce.js";

/** A message body as a Workflow writes it. */
export type MessageBody = { waiter?: CompletionWaiter; kind: string; status: string } & Record<string, unknown>;

/** The prefix a step's error message carries for a refusal no retry changes. */
const REFUSED = "refused:";
/** The prefix a step's error message carries for a failure our side may retry. */
const FAILED = "failed:";

/**
 * A refusal no retry can change, naming its reason. The reason travels in the
 * message, which is what survives a step boundary.
 * @param reason - Why.
 * @returns The error to throw from a step.
 */
export function refusedError(reason: string): NonRetryableError {
  return new NonRetryableError(`${REFUSED}${reason}`);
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
 * How long a step may run: what is left until the deadline it serves.
 * @param deadlineAt - The deadline, in epoch ms.
 * @returns The timeout in ms, at least one second.
 */
export function untilDeadline(deadlineAt: number): number {
  return Math.max(1_000, deadlineAt - Date.now());
}

/**
 * Write one message in two steps (design 4.6): `announce-id` makes a random
 * id, `announce` writes under `instanceId:kind:id`. A retry of `announce` in
 * the same run reuses the cached id, so the outbox keeps one copy; a restart
 * from before `announce-id` writes a new id, which an unacknowledged old
 * message cannot block.
 * @param step - The run's step API.
 * @param env - The bindings.
 * @param message - What to write.
 * @param message.instanceId - The instance writing it.
 * @param message.body - The message body.
 * @param message.suffix - `""` for the first message, `"-2"` for the second.
 * @param message.retentionMs - How long the outbox keeps it unacknowledged.
 * @returns Nothing, once it is written.
 * @throws {Error} When the write still fails after the platform's retries.
 */
export async function announceStep(
  step: WorkflowStep,
  env: Env,
  message: { instanceId: string; body: MessageBody; suffix?: string; retentionMs?: number },
): Promise<void> {
  const suffix = message.suffix ?? "";
  const randomId = await step.do(`announce-id${suffix}`, async () => crypto.randomUUID());
  await step.do(`announce${suffix}`, async () => {
    await announce(env, {
      dedupeKey: `${message.instanceId}:${message.body.kind}:${randomId}`,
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

/** The statuses in which an instance has ended. */
export const ENDED: ReadonlySet<string> = new Set(["complete", "errored", "terminated"]);

/**
 * Whether the platform refused a lookup because no instance has the id
 * (`instance.not_found`); any other failure is the platform's and is retried.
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
 * @param audio.deadlineAt - The deadline its read is held to.
 * @returns Nothing.
 */
export async function startPeaksStep(
  step: WorkflowStep,
  env: Env,
  audio: { storageKey: string; contentType: string; deadlineAt: number },
): Promise<void> {
  try {
    await step.do("start-peaks", async () => {
      await createInstance(env.PEAKS_WORKFLOW, await workflowInstanceId("pk", audio.storageKey), audio);
    });
  } catch (err) {
    noteFailure("ingest_peaks_start_failed", { storageKey: audio.storageKey }, err);
  }
}
