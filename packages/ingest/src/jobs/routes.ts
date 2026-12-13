// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The job endpoints (inner#888 §8.1, inner#1711 §3.7). Our worker submits and reads. A web-animation job's cancel is
 * sent once by our server when the user cancels, and once by our worker after a call about a running job still failed
 * and it failed the execution. Each takes the shared secret. A job lives in the object its class's namespace names
 * after the job id, so submitting the same id again reaches the same object, and reading names the class the job was
 * submitted to. A web-animation submit carries the waiter the job's completion messages go to.
 *
 * Web-animation execution is optional on a deployment: without the `WEB_ANIMATION` binding its submit, read and cancel
 * answer 501 `feature_disabled` before the namespace is touched, and so does a submit with no model plan, without
 * `KEY_UNSEAL_PRIVATE_KEY`, or whose sealed keys are absent or do not open. The Worker holds no model key of its own
 * (inner#1953): a submit's keys are opened here and handed to the job object beside the job, which holds them in memory
 * only. The worker reads 501 as a terminal answer, while every other job keeps working.
 */

import { miniToolJobRequestSchema, miniToolPlanJobRequestSchema } from "@breatic/shared";
import {
  WEB_ANIMATION_CONTAINER_CLASS,
  WEB_ANIMATION_RENDER_CONTAINER_CLASS,
  webAnimationJobCancelSchema,
  webAnimationJobRequestSchema,
  webAnimationRenderJobRequestSchema,
} from "@breatic/shared/web-animation-job";
import { ModelKeysUnreadable, openModelKeys } from "@breatic/shared/space-content";

import { stubNamed } from "@ingest/durable-stub.js";
import { fromOurBackend } from "@ingest/backend-secret.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import {
  CLASS_BINDINGS,
  type MiniToolClass,
  type MiniToolEnv,
} from "@ingest/jobs/mini-tool-container.js";
import type { WebAnimationContainer, WebAnimationEnv } from "@ingest/jobs/web-animation-container.js";
import type { WebAnimationRenderContainer, WebAnimationRenderEnv } from "@ingest/jobs/web-animation-render-container.js";

/** What the job endpoints read. */
export type JobsEnv = MiniToolEnv & WebAnimationEnv & WebAnimationRenderEnv & { INGEST_SHARED_SECRET: string };

/** `/jobs/<class>/<id>`. */
export const JOB_PATH = /^\/jobs\/([^/]+)\/([^/]+)$/;

/** `/jobs/WebAnimationContainer/<id>/cancel` and `/jobs/WebAnimationRenderContainer/<id>/cancel`. */
export const WEB_ANIMATION_CANCEL_PATH = new RegExp(`^/jobs/(${WEB_ANIMATION_CONTAINER_CLASS}|${WEB_ANIMATION_RENDER_CONTAINER_CLASS})/([^/]+)/cancel$`);

/**
 * The namespace a mini-tool class is bound under.
 * @param env - The bindings.
 * @param containerClass - The class a job names.
 * @returns The namespace, or null for a class this Worker does not bind.
 */
function namespaceOf(env: JobsEnv, containerClass: string): MiniToolEnv["MINI_TOOL_STD1"] | null {
  if (!Object.hasOwn(CLASS_BINDINGS, containerClass)) return null;
  // Every class shares one shape; only their instance size and image differ.
  return env[CLASS_BINDINGS[containerClass as MiniToolClass]] ?? null;
}

/**
 * The binding a known class is reached through when this deployment has not configured it (`MINI_TOOL_GL` is optional,
 * so a deployment without the GL image answers its jobs with the binding's name rather than a crash).
 * @param env - The bindings.
 * @param containerClass - The class a job names.
 * @returns The missing binding's name, or null.
 */
function missingBinding(env: JobsEnv, containerClass: string): string | null {
  if (!Object.hasOwn(CLASS_BINDINGS, containerClass)) return null;
  const binding = CLASS_BINDINGS[containerClass as MiniToolClass];
  return env[binding] === undefined ? binding : null;
}

/** The binding each web-animation class runs under. */
const WEB_ANIMATION_BINDINGS = {
  [WEB_ANIMATION_CONTAINER_CLASS]: "WEB_ANIMATION",
  [WEB_ANIMATION_RENDER_CONTAINER_CLASS]: "WEB_ANIMATION_RENDER",
} as const;

/** A web-animation container class. */
type WebAnimationClass = keyof typeof WEB_ANIMATION_BINDINGS;

/** The namespace a web-animation class runs under. */
type WebAnimationNamespace<C extends WebAnimationClass> = NonNullable<JobsEnv[(typeof WEB_ANIMATION_BINDINGS)[C]]>;

/**
 * Whether a class a job names is one of the web-animation classes.
 * @param containerClass - The class.
 * @returns True for the creation and the render class.
 */
function isWebAnimationClass(containerClass: string): containerClass is WebAnimationClass {
  return Object.hasOwn(WEB_ANIMATION_BINDINGS, containerClass);
}

/**
 * The namespace a web-animation class runs under, when the deployment binds it.
 * @param env - The bindings.
 * @param containerClass - The class.
 * @returns The namespace, or null when the binding is missing.
 */
function webAnimationNamespace<C extends WebAnimationClass>(env: JobsEnv, containerClass: C): WebAnimationNamespace<C> | null {
  return env[WEB_ANIMATION_BINDINGS[containerClass]] ?? null;
}

/**
 * The stub of a web-animation job's object, when the deployment binds its class.
 * @param env - The bindings.
 * @param containerClass - The class the job runs on.
 * @param jobId - The job id.
 * @returns The stub, or null when the binding is missing.
 */
function webAnimationStub(
  env: JobsEnv,
  containerClass: WebAnimationClass,
  jobId: string,
): DurableObjectStub<WebAnimationContainer> | DurableObjectStub<WebAnimationRenderContainer> | null {
  // One branch per class: stubNamed cannot infer its object type from a union of the two namespaces.
  if (containerClass === WEB_ANIMATION_CONTAINER_CLASS) {
    const namespace = webAnimationNamespace(env, containerClass);
    return namespace === null ? null : stubNamed(namespace, jobId);
  }
  const namespace = webAnimationNamespace(env, containerClass);
  return namespace === null ? null : stubNamed(namespace, jobId);
}

/**
 * The answer while web-animation execution is not configured.
 * @returns 501 `feature_disabled`.
 */
function featureDisabled(): Response {
  return new Response("feature_disabled", { status: 501 });
}

/**
 * Answer a web-animation submit: the job's report, or why it has none. Outcomes cross the Durable Object RPC boundary
 * as values, since a thrown error loses its class and name there.
 * @param answer - What the job's object answered.
 * @param failure - The event a container that could not start is noted under.
 * @param jobId - The job.
 * @returns 200 with its report; 410 after a cancel that came before any submit; 503 when the container could not start.
 */
function submittedAnswer(answer: object, failure: string, jobId: string): Response {
  // The RPC stub's type drops the report member (its report has `unknown` fields), so it is told apart by the key.
  if ("report" in answer) return Response.json(answer.report);
  // `start_failed` is the one answer that carries a reason.
  if ("reason" in answer && typeof answer.reason === "string") {
    noteFailure(failure, { jobId, reason: answer.reason });
    return new Response("The container could not start", { status: 503 });
  }
  return new Response("Cancelled before it was submitted", { status: 410 });
}

/**
 * Start a web-animation job, or answer the one already holding its id.
 * @param body - The parsed request body.
 * @param env - The bindings.
 * @returns 200 with its report; 400 for a body that is not a job; 410 after a cancel that came before any submit;
 *   501 when the feature is off, the job has no plan, or its keys are absent or do not open here; 503 when the
 *   container could not start.
 * @throws {unknown} What the object throws.
 */
async function submitWebAnimationJob(body: unknown, env: JobsEnv): Promise<Response> {
  const namespace = webAnimationNamespace(env, WEB_ANIMATION_CONTAINER_CLASS);
  if (namespace === null) return featureDisabled();
  const parsed = webAnimationJobRequestSchema.safeParse(body);
  if (!parsed.success) return new Response("Not a job", { status: 400 });
  const { sealedKeys, ...job } = parsed.data;
  const privateKey = env.KEY_UNSEAL_PRIVATE_KEY ?? "";
  if (privateKey === "") {
    // The binding is here and the secret is not: the deployment's configuration, told in the log by name.
    noteFailure("ingest_web_animation_unseal_key_unset", { jobId: job.jobId, secret: "KEY_UNSEAL_PRIVATE_KEY" });
    return featureDisabled();
  }
  if (job.messagesPlan === undefined || sealedKeys === undefined) return featureDisabled();
  let keys: Record<string, string>;
  try {
    keys = await openModelKeys(sealedKeys, privateKey);
  } catch (err) {
    if (!(err instanceof ModelKeysUnreadable)) throw err;
    // The worker sealed to a public key that is not this Worker's: a deployment's configuration, not this run's.
    noteFailure("ingest_web_animation_keys_unreadable", { jobId: job.jobId });
    return featureDisabled();
  }
  return submittedAnswer(await stubNamed(namespace, job.jobId).submit(job, keys), "ingest_web_animation_start_failed", job.jobId);
}

/**
 * Start an export's render job, or answer the one already holding its id.
 * @param body - The parsed request body.
 * @param env - The bindings.
 * @returns 200 with its report; 400 for a body that is not a render job; 410 after a cancel that came before any
 *   submit; 501 when exports are off; 503 when the container could not start.
 * @throws {unknown} What the object throws.
 */
async function submitRenderJob(body: unknown, env: JobsEnv): Promise<Response> {
  const namespace = webAnimationNamespace(env, WEB_ANIMATION_RENDER_CONTAINER_CLASS);
  if (namespace === null) return featureDisabled();
  const parsed = webAnimationRenderJobRequestSchema.safeParse(body);
  if (!parsed.success) return new Response("Not a render job", { status: 400 });
  const job = parsed.data;
  return submittedAnswer(await stubNamed(namespace, job.jobId).submit(job), "ingest_web_animation_render_start_failed", job.jobId);
}

/**
 * `POST /jobs` — start a job, or answer the one already holding its id.
 * @param request - The request.
 * @param env - The bindings.
 * @returns 200 with the job's report; 400 for a body that is not a job or a class this Worker does not bind; 401
 *   without the secret; 409 when a planned job's id is resubmitted with a different request; 503 naming the binding when
 *   the class's binding is not configured, or when the container could not start; web-animation answers as above.
 * @throws {unknown} What a job object throws.
 */
export async function submitJob(request: Request, env: JobsEnv): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const body: unknown = await request.json().catch(() => null);
  const containerClass = typeof body === "object" && body !== null ? (body as { containerClass?: unknown }).containerClass : undefined;
  if (containerClass === WEB_ANIMATION_CONTAINER_CLASS) return submitWebAnimationJob(body, env);
  if (containerClass === WEB_ANIMATION_RENDER_CONTAINER_CLASS) return submitRenderJob(body, env);
  // As for web animation, a class this deployment leaves unbound is answered before the body is read as a job.
  const missing = typeof containerClass === "string" ? missingBinding(env, containerClass) : null;
  if (missing !== null) {
    noteFailure("ingest_mini_tool_binding_missing", { containerClass, binding: missing });
    return new Response(`The ${missing} binding is not configured`, { status: 503 });
  }
  const version = typeof body === "object" && body !== null && "schemaVersion" in body ? body.schemaVersion : undefined;
  const parsed = version === 2 ? miniToolPlanJobRequestSchema.safeParse(body) : miniToolJobRequestSchema.safeParse(body);
  if (!parsed.success) return new Response("Not a job", { status: 400 });
  const job = parsed.data;
  const namespace = namespaceOf(env, job.containerClass);
  if (namespace === null) return new Response("Unknown container class", { status: 400 });
  const answer = await stubNamed(namespace, job.jobId).submit(job);
  if (answer.kind === "conflict") return new Response("Job identity conflict", { status: 409 });
  if (answer.kind === "start_failed") {
    noteFailure("ingest_mini_tool_start_failed", { jobId: job.jobId, containerClass: job.containerClass, reason: answer.reason });
    return new Response("The container could not start", { status: 503 });
  }
  return Response.json(answer.report);
}

/**
 * `GET /jobs/<class>/<id>` — how a job is doing.
 * @param request - The request.
 * @param env - The bindings.
 * @param containerClass - The class it was submitted to.
 * @param jobId - Its id.
 * @returns 200 with its report; 404 when that class holds no such job; 401 without the secret; 503 naming the binding
 *   when the class's binding is not configured; 501 for a web-animation job while the feature is off.
 */
export async function readJob(request: Request, env: JobsEnv, containerClass: string, jobId: string): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const className = decodeURIComponent(containerClass);
  if (isWebAnimationClass(className)) {
    const stub = webAnimationStub(env, className, decodeURIComponent(jobId));
    if (stub === null) return featureDisabled();
    const report = await stub.report();
    return report === null ? new Response("No such job", { status: 404 }) : Response.json(report);
  }
  const missing = missingBinding(env, className);
  if (missing !== null) return new Response(`The ${missing} binding is not configured`, { status: 503 });
  const namespace = namespaceOf(env, className);
  if (namespace === null) return new Response("No such job", { status: 404 });
  const report = await stubNamed(namespace, decodeURIComponent(jobId)).report();
  return report === null ? new Response("No such job", { status: 404 }) : Response.json(report);
}

/**
 * `POST /jobs/<WebAnimationContainer|WebAnimationRenderContainer>/<id>/cancel` — stop a job; with none yet, refuse
 * its submit until the body's deadline.
 * @param request - The request, carrying `{deadlineAt}`.
 * @param env - The bindings.
 * @param containerClass - Which of the two classes the job runs on.
 * @param jobId - The URL-encoded job id.
 * @returns 200 with the report after the cancel; 400 for a body that is not a cancel; 401 without the secret; 501
 *   while the class is not bound.
 */
export async function cancelWebAnimationJob(request: Request, env: JobsEnv, containerClass: string, jobId: string): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  // The route's path admits only the two web-animation classes.
  const stub = isWebAnimationClass(containerClass) ? webAnimationStub(env, containerClass, decodeURIComponent(jobId)) : null;
  if (stub === null) return featureDisabled();
  const parsed = webAnimationJobCancelSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response("Not a cancel", { status: 400 });
  return Response.json(await stub.cancel(parsed.data.deadlineAt));
}
