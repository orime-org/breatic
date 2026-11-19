// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The keyed Workflows routes (#1532 design 4.6, 4.8). Only our services call
 * them, with the shared secret:
 *
 * | Route | Does |
 * |---|---|
 * | `GET /workflows/{id}` | the instance's status, with its output once complete; 404 when it does not exist or is past retention |
 * | `POST /workflows/{id}/restart` | restart an errored instance from its restart step; 409 in any other status |
 * | `POST /workflows/{id}/terminate` | terminate it; an instance that already ended or never existed answers 200 |
 * | `POST /workflows/ft` | create the ft_ instance for a link under an upload ticket |
 *
 * The id names its Workflow by its prefix, and is computed from the work's
 * key, so the routes keep no state.
 */

import {
  completionWaiterSchema,
  verifyUploadTicket,
  workflowInstanceId,
  type MediaLimits,
  type WorkflowInstancePrefix,
} from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { fromOurBackend } from "@ingest/backend-secret.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import { alreadyExists } from "@ingest/workflows/steps.js";
import { AIGC_RESTART_STEP, type AigcParams } from "@ingest/workflows/aigc-workflow.js";

/** `/workflows/{id}`. */
export const WORKFLOW_STATUS_PATH = /^\/workflows\/((?:ai|up|ft|pk)_[0-9a-f]{40})$/;
/** `/workflows/{id}/restart` or `/terminate`. */
export const WORKFLOW_ACTION_PATH = /^\/workflows\/((?:ai|up|ft|pk)_[0-9a-f]{40})\/(restart|terminate)$/;

/**
 * The step each Workflow restarts from, and the statuses it restarts in: up_
 * and ft_ rerun their message once errored; ai_ reruns the provider's steps
 * once errored or complete (design 4.6).
 */
const RESTART: Partial<Record<WorkflowInstancePrefix, { from: string; statuses: ReadonlySet<string> }>> = {
  up: { from: "announce", statuses: new Set(["errored"]) },
  ft: { from: "announce", statuses: new Set(["errored"]) },
  ai: { from: AIGC_RESTART_STEP, statuses: new Set(["errored", "complete"]) },
};

/** The statuses in which an instance has ended. */
const ENDED = new Set(["complete", "errored", "terminated"]);

/** An instance as the routes use it. */
interface InstanceHandle {
  status(): Promise<{ status: string; output?: unknown }>;
  restart(options?: { from: { name: string } }): Promise<void>;
  terminate(): Promise<void>;
}

/** A Workflow binding as the routes use it. */
interface WorkflowHandle {
  get(id: string): Promise<InstanceHandle>;
  createBatch(batch: { id: string; params: unknown }[]): Promise<unknown>;
}

/**
 * The Workflow an instance id names.
 * @param env - The bindings.
 * @param id - The instance id.
 * @returns Its binding.
 */
function workflowFor(env: Env, id: string): WorkflowHandle {
  const prefix = id.slice(0, 2) as WorkflowInstancePrefix;
  const bindings: Record<WorkflowInstancePrefix, unknown> = {
    up: env.UPLOAD_FINISH_WORKFLOW,
    ft: env.FETCH_WORKFLOW,
    pk: env.PEAKS_WORKFLOW,
    ai: env.AIGC_WORKFLOW,
  };
  return bindings[prefix] as WorkflowHandle;
}

/**
 * Look an instance up, or null when it does not exist.
 * @param env - The bindings.
 * @param id - The instance id.
 * @returns The instance, or null.
 */
async function instanceOrNull(env: Env, id: string): Promise<InstanceHandle | null> {
  try {
    return await workflowFor(env, id).get(id);
  } catch {
    return null;
  }
}

/**
 * `GET /workflows/{id}`.
 * @param request - Our service's request.
 * @param env - The bindings.
 * @param id - The instance id.
 * @returns 200 with `{status, output?}`, 404, or 401.
 */
export async function readWorkflowInstance(request: Request, env: Env, id: string): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const instance = await instanceOrNull(env, id);
  if (instance === null) return new Response("Not found", { status: 404 });
  const { status, output } = await instance.status();
  return Response.json(status === "complete" ? { status, output } : { status });
}

/**
 * `POST /workflows/{id}/restart` and `/terminate`.
 * @param request - Our service's request.
 * @param env - The bindings.
 * @param id - The instance id.
 * @param action - Which.
 * @returns The answer.
 */
export async function actOnWorkflowInstance(
  request: Request,
  env: Env,
  id: string,
  action: "restart" | "terminate",
): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const instance = await instanceOrNull(env, id);
  if (action === "terminate") {
    if (instance === null) return Response.json({ ok: true });
    try {
      await instance.terminate();
    } catch (err) {
      // The platform refuses to terminate an instance that already ended; for
      // the caller that is the outcome it asked for.
      const { status } = await instance.status();
      if (!ENDED.has(status)) {
        noteFailure("ingest_workflow_terminate_failed", { id, status }, err);
        return new Response("Could not terminate", { status: 503 });
      }
    }
    return Response.json({ ok: true });
  }
  if (instance === null) return new Response("Not found", { status: 404 });
  const { status } = await instance.status();
  const restart = RESTART[id.slice(0, 2) as WorkflowInstancePrefix];
  if (restart === undefined || !restart.statuses.has(status)) return new Response(`Not restartable: ${status}`, { status: 409 });
  await instance.restart({ from: { name: restart.from } });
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
 * Create one instance, an existing id counting as created.
 * @param workflow - The Workflow.
 * @param id - The id.
 * @param params - The params.
 * @returns Nothing, once it exists.
 * @throws {Error} When the platform refuses for any other reason.
 */
export async function createOrFind<P>(
  workflow: { createBatch(batch: { id: string; params: P }[]): Promise<unknown> },
  id: string,
  params: P,
): Promise<void> {
  try {
    await workflow.createBatch([{ id, params }]);
  } catch (err) {
    if (!alreadyExists(err)) throw err;
  }
}

/** What `POST /workflows/ft` carries beside the ticket. */
interface FetchStartBody {
  url?: unknown;
  deadlineAt?: unknown;
  coverKey?: unknown;
  limits?: unknown;
  waiter?: unknown;
  retentionMs?: unknown;
}

/**
 * `POST /workflows/ft`: create the ft_ instance for a link.
 * @param request - Our service's request, with the ticket in `x-upload-ticket`.
 * @param env - The bindings.
 * @param limitsOf - Reads the upright limits the body names.
 * @returns 202 `{instanceId}`, 400 for a bad body, 401, or 429/503 when the
 *   platform refused the create.
 */
export async function startFetchInstance(
  request: Request,
  env: Env,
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
  const waiter = body.waiter === undefined ? undefined : completionWaiterSchema.safeParse(body.waiter);
  if (waiter !== undefined && !waiter.success) return new Response("Bad waiter", { status: 400 });

  const storageKey = verified.payload.storageKey;
  const instanceId = await workflowInstanceId("ft", storageKey);
  const params = {
    upload: verified.payload,
    url: body.url,
    deadlineAt: body.deadlineAt,
    limits: limitsOf(body.limits),
    ...(typeof body.coverKey === "string" && { coverKey: body.coverKey }),
    ...(waiter?.success === true && { waiter: waiter.data }),
    ...(typeof body.retentionMs === "number" && { retentionMs: body.retentionMs }),
  };
  try {
    await createOrFind(env.FETCH_WORKFLOW, instanceId, params);
  } catch (err) {
    return createRefused(err, { storageKey, instanceId });
  }
  return Response.json({ instanceId }, { status: 202 });
}

/**
 * `POST /workflows/ai`: create the ai_ instance for a task (design 4.7). The
 * id is computed from the task id, so a task run again meets its first
 * instance (10405) and never starts a second paid generation.
 * @param request - Our worker service's request.
 * @param env - The bindings.
 * @returns 202 `{instanceId}`, 400 for a bad body, 401, or 429/503 when the
 *   platform refused the create.
 */
export async function startAigcInstance(request: Request, env: Env): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const body = (await request.json<Record<string, unknown>>().catch(() => null)) ?? {};
  const { taskId, waiter, spec, sealedKeys, grants, deadlineAt, retentionMs } = body;
  const readWaiter = completionWaiterSchema.safeParse(waiter);
  if (
    typeof taskId !== "string" ||
    taskId === "" ||
    !readWaiter.success ||
    typeof sealedKeys !== "string" ||
    !Array.isArray(grants) ||
    typeof deadlineAt !== "number" ||
    spec === undefined
  ) {
    return new Response("Not an AIGC run", { status: 400 });
  }
  const instanceId = await workflowInstanceId("ai", taskId);
  const params: AigcParams = {
    taskId,
    waiter: readWaiter.data,
    spec,
    sealedKeys,
    grants: grants as AigcParams["grants"],
    deadlineAt,
    requestOrigin: new URL(request.url).origin,
    ...(typeof retentionMs === "number" && { retentionMs }),
  };
  try {
    await createOrFind(env.AIGC_WORKFLOW, instanceId, params);
  } catch (err) {
    return createRefused(err, { taskId, instanceId });
  }
  return Response.json({ instanceId }, { status: 202 });
}
