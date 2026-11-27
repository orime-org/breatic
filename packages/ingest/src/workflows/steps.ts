// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Steps every Workflow here shares (inner#2072 design 4.6): writing a message,
 * creating another instance under an id computed from its key, and reading
 * what a failed step said.
 */

import type { WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";

import { workflowInstanceId, type CompletionWaiter } from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import { announce } from "@ingest/workflows/announce.js";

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
  env: Env,
  message: { instanceId: string; body: MessageBody; suffix?: string; retentionMs?: number },
): Promise<void> {
  await step.do(`announce${message.suffix ?? ""}`, { retries: STEP_RETRIES }, async () => {
    await announce(env, {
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
  env: Env,
  audio: { storageKey: string; contentType: string; budgetMs: number },
): Promise<void> {
  try {
    await step.do("start-peaks", { retries: STEP_RETRIES }, async () => {
      await createInstance(env.PEAKS_WORKFLOW, await workflowInstanceId("pk", audio.storageKey), audio);
    });
  } catch (err) {
    noteFailure("ingest_peaks_start_failed", { storageKey: audio.storageKey }, err);
  }
}
