// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The keyed Workflows routes (inner#2072 design 4.6, 4.8). Only our services call
 * them, with the shared secret:
 *
 * | Route | Does |
 * |---|---|
 * | `GET /workflows/{id}` | the instance's status, with its output once complete; 404 when it does not exist or is past retention |
 * | `POST /workflows/{id}/terminate` | terminate it; an instance that already ended or never existed answers 200 |
 * | `POST /workflows/ft` | create the ft_ instance for a link under an upload ticket |
 * | `POST /media-measures` | create the md_ instance that reads a stored object's media again (inner#2379) |
 *
 * The id names its Workflow by its prefix, and is computed from the work's
 * key, so the routes keep no state. Nothing restarts an instance: an errored
 * one is settled as failed by the task that waits on it (design 4.4).
 */

import {
  completionWaiterSchema,
  halfWidthRollSchema,
  modelStepOutputSchema,
  verifyUploadTicket,
  workflowInstanceId,
  type MediaLimits,
  type MediaMeasureStart,
} from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { fromOurBackend } from "@ingest/backend-secret.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import { TaskNotEndedError } from "@ingest/workflows/steps.js";
import type { MediaMeasureParams } from "@ingest/workflows/media-measure.js";
import type { BackgroundTasks } from "@ingest/platform/types.js";

/** `/workflows/{id}`. */
export const WORKFLOW_STATUS_PATH = /^\/workflows\/((?:up|ft|pk|md)_[0-9a-f]{40})$/;
/** `/workflows/{id}/terminate`. */
export const WORKFLOW_TERMINATE_PATH = /^\/workflows\/((?:up|ft|pk|md)_[0-9a-f]{40})\/terminate$/;

/**
 * `GET /workflows/{id}`.
 * @param request - Our service's request.
 * @param env - The bindings.
 * @param tasks - The background tasks.
 * @param id - The instance id.
 * @returns 200 with `{status, output?}`, 404, or 401.
 * @throws {Error} When the platform could not answer the lookup.
 */
export async function readWorkflowInstance(request: Request, env: Env, tasks: BackgroundTasks, id: string): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const read = await tasks.status(id);
  if (read === null) return new Response("Not found", { status: 404 });
  return Response.json(read);
}

/**
 * `POST /workflows/{id}/terminate`.
 * @param request - Our service's request.
 * @param env - The bindings.
 * @param tasks - The background tasks.
 * @param id - The instance id.
 * @returns 200 once the instance has ended, including one that already had
 *   or never existed; 503 when the platform could not terminate it; 401.
 * @throws {Error} When the platform could not answer the lookup.
 */
export async function terminateWorkflowInstance(request: Request, env: Env, tasks: BackgroundTasks, id: string): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  try {
    await tasks.terminate(id);
  } catch (err) {
    // Written down by the tasks, with the status the instance was left in.
    if (err instanceof TaskNotEndedError) return new Response("Could not terminate", { status: 503 });
    throw err;
  }
  return Response.json({ ok: true });
}

/**
 * Answer a create the platform refused: 429 when it was the rate limit, 503
 * otherwise. Neither is 400 or 409, which tell our task to void the grant.
 * @param err - What the create threw.
 * @param ctx - What names the attempt.
 * @returns The answer.
 */
export function createRefused(err: unknown, ctx: Record<string, unknown>): Response {
  const rateLimited =
    (typeof err === "object" && err !== null && (err as { code?: unknown }).code === 429) ||
    (err instanceof Error && err.message.includes("429"));
  noteFailure("ingest_workflow_create_failed", { ...ctx, rateLimited }, err);
  return new Response("Could not start the work", { status: rateLimited ? 429 : 503 });
}

/**
 * Whether a request carried a usable task budget. This Worker reads no
 * configuration of its own, so the waveform and deferred media reads take
 * their two hours from the request (inner#1367).
 * @param sent - What the request carried.
 * @returns True for a positive whole number of ms.
 */
export function isBudget(sent: unknown): sent is number {
  return typeof sent === "number" && Number.isSafeInteger(sent) && sent > 0;
}

/** What `POST /workflows/ft` carries beside the ticket. */
interface FetchStartBody {
  url?: unknown;
  deadlineAt?: unknown;
  budgetMs?: unknown;
  coverKey?: unknown;
  limits?: unknown;
  waiter?: unknown;
  retentionMs?: unknown;
  stepOutput?: unknown;
  rollHalfWidth?: unknown;
}

/**
 * `POST /workflows/ft`: create the ft_ instance for a link.
 * @param request - Our service's request, with the ticket in `x-upload-ticket`.
 * @param env - The bindings.
 * @param tasks - The background tasks.
 * @param limitsOf - Reads the upright limits the body names.
 * @returns 202 `{instanceId}` ({@link started}), 400 for a bad body, 401, or 429/503 when the
 *   platform refused the create.
 */
export async function startFetchInstance(
  request: Request,
  env: Env,
  tasks: BackgroundTasks,
  limitsOf: (sent: unknown) => MediaLimits | null,
): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const ticket = request.headers.get("x-upload-ticket");
  if (ticket === null) return new Response("Unauthorized", { status: 401 });
  const verified = await verifyUploadTicket(ticket, env.INGEST_SHARED_SECRET, Date.now());
  if (!verified.ok) return new Response("Unauthorized", { status: 401 });

  const body = (await request.json<FetchStartBody>().catch(() => null)) ?? {};
  if (typeof body.url !== "string" || !body.url.startsWith("https://")) {
    return new Response("A https source url is required", { status: 400 });
  }
  if (typeof body.deadlineAt !== "number" || !Number.isFinite(body.deadlineAt)) {
    return new Response("deadlineAt is required", { status: 400 });
  }
  if (!isBudget(body.budgetMs)) return new Response("budgetMs is required", { status: 400 });
  const waiter = body.waiter === undefined ? undefined : completionWaiterSchema.safeParse(body.waiter);
  if (waiter !== undefined && !waiter.success) return new Response("Bad waiter", { status: 400 });
  const stepOutput = body.stepOutput === undefined ? undefined : modelStepOutputSchema.safeParse(body.stepOutput);
  if (stepOutput !== undefined && !stepOutput.success) return new Response("Bad stepOutput", { status: 400 });

  const rollHalfWidth = body.rollHalfWidth === undefined ? undefined : halfWidthRollSchema.safeParse(body.rollHalfWidth);
  if (rollHalfWidth !== undefined && !rollHalfWidth.success) return new Response("Bad rollHalfWidth", { status: 400 });

  const storageKey = verified.payload.storageKey;
  const instanceId = await workflowInstanceId("ft", storageKey);
  const params = {
    upload: verified.payload,
    url: body.url,
    deadlineAt: body.deadlineAt,
    budgetMs: body.budgetMs,
    limits: limitsOf(body.limits),
    ...(typeof body.coverKey === "string" && { coverKey: body.coverKey }),
    ...(waiter?.success === true && { waiter: waiter.data }),
    ...(stepOutput?.success === true && { stepOutput: stepOutput.data }),
    ...(rollHalfWidth?.success === true && { rollHalfWidth: rollHalfWidth.data }),
    ...(typeof body.retentionMs === "number" && { retentionMs: body.retentionMs }),
  };
  try {
    await tasks.create(instanceId, "ft", params);
  } catch (err) {
    return createRefused(err, { storageKey, instanceId });
  }
  return started(instanceId, rollHalfWidth !== undefined);
}

/**
 * The answer to a request whose instance exists. One that asked for its picture
 * rolled is told it will be: our service takes an answer without that as a
 * Worker that cannot (inner#1696).
 * @param instanceId - The instance.
 * @param rollHalfWidth - Whether the picture will be rolled half its width.
 * @returns 202 with the instance's id.
 */
export function started(instanceId: string, rollHalfWidth: boolean): Response {
  return Response.json({ instanceId, ...(rollHalfWidth && { rollHalfWidth }) }, { status: 202 });
}

/**
 * `POST /media-measures`: create the md_ instance that reads a stored object's
 * media again (inner#2379). The key and the due time name it, so the same
 * request meets the first instance and the next due time starts another.
 * @param request - Our service's request.
 * @param env - The bindings.
 * @param tasks - The background tasks.
 * @returns 202 `{instanceId}`, 400 for a bad body, 401, or 429/503 when the
 *   platform refused the create.
 */
export async function startMediaMeasureInstance(request: Request, env: Env, tasks: BackgroundTasks): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const body = (await request.json<Partial<Record<keyof MediaMeasureStart, unknown>>>().catch(() => null)) ?? {};
  const { storageKey, contentType, coverKey, dueAt, budgetMs } = body;
  if (typeof storageKey !== "string" || storageKey === "") return new Response("storageKey is required", { status: 400 });
  if (typeof contentType !== "string" || contentType === "") return new Response("contentType is required", { status: 400 });
  if (typeof dueAt !== "number" || !Number.isFinite(dueAt)) return new Response("dueAt is required", { status: 400 });
  if (!isBudget(budgetMs)) return new Response("budgetMs is required", { status: 400 });
  const instanceId = await workflowInstanceId("md", `${storageKey}:${dueAt}`);
  try {
    await tasks.create(instanceId, "md", {
      storageKey,
      contentType,
      budgetMs,
      ...(typeof coverKey === "string" && { coverKey }),
    } satisfies MediaMeasureParams);
  } catch (err) {
    return createRefused(err, { storageKey, instanceId });
  }
  return Response.json({ instanceId }, { status: 202 });
}
