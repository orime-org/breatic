// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The keyed routes of read requests (inner#2072 design 4.5, 4.8). A server
 * process starts an Agent's read under the turn's request id with its inbox as
 * the waiter, waits for the completion message, then reads the result by the
 * same id; a stopped turn cancels it. The worker starts a media read for the
 * JPEG or MP3 copy of a run's file with its job as the waiter (inner#2134).
 *
 * | Route | Object |
 * |---|---|
 * | `POST /page-reads`, `GET /page-reads/{id}`, `POST /page-reads/{id}/cancel` | the WebReader named by the request id |
 * | `POST /media-reads`, `GET /media-reads/{id}?storageKey=`, `POST /media-reads/{id}/cancel` | the MediaContainer named by the storage key |
 */

import {
  agentPictureSpecSchema,
  completionWaiterSchema,
  modelAudioSpecSchema,
  readPagesRequestSchema,
  type AgentPictureSpec,
  type CompletionWaiter,
  type ModelAudioSpec,
} from "@breatic/shared";

import { stubNamed } from "@ingest/durable-stub.js";
import { fromOurBackend } from "@ingest/backend-secret.js";
import type { MediaContainer } from "@ingest/media-container.js";
import type { WebReaderContainer } from "@ingest/web-reader-container.js";

/** The bindings these routes read. */
export interface WebReaderEnv {
  INGEST_SHARED_SECRET: string;
  WEB_READER: DurableObjectNamespace<WebReaderContainer>;
}

/** `/page-reads/{id}`. */
export const PAGE_READ_PATH = /^\/page-reads\/([^/]+)$/;
/** `/page-reads/{id}/cancel`. */
export const PAGE_READ_CANCEL_PATH = /^\/page-reads\/([^/]+)\/cancel$/;
/** `/media-reads/{id}`. */
export const MEDIA_READ_PATH = /^\/media-reads\/([^/]+)$/;
/** `/media-reads/{id}/cancel`. */
export const MEDIA_READ_CANCEL_PATH = /^\/media-reads\/([^/]+)\/cancel$/;

/** What every start carries beside what it reads. */
interface StartFields {
  requestId: string;
  waiter: CompletionWaiter;
  deadlineAt: number;
  retentionMs?: number;
}

/**
 * Read the fields every start carries.
 * @param body - The body.
 * @returns The fields, or null when one is missing or wrong.
 */
function startFieldsOf(body: unknown): StartFields | null {
  if (typeof body !== "object" || body === null) return null;
  const { requestId, waiter, deadlineAt, retentionMs } = body as Record<string, unknown>;
  const readWaiter = completionWaiterSchema.safeParse(waiter);
  if (typeof requestId !== "string" || requestId.length === 0 || requestId.length > 300) return null;
  if (!readWaiter.success || typeof deadlineAt !== "number" || !Number.isInteger(deadlineAt)) return null;
  if (retentionMs !== undefined && (typeof retentionMs !== "number" || !Number.isInteger(retentionMs) || retentionMs <= 0)) return null;
  return { requestId, waiter: readWaiter.data, deadlineAt, ...(retentionMs !== undefined && { retentionMs }) };
}

/**
 * Read a media read start.
 * @param body - The body.
 * @returns The start, or null when it is not one.
 */
function mediaStartOf(
  body: unknown,
): (StartFields & { storageKey: string; contentType: string; agentPicture?: AgentPictureSpec; modelAudio?: ModelAudioSpec }) | null {
  const fields = startFieldsOf(body);
  if (fields === null) return null;
  const { storageKey, contentType, agentPicture, modelAudio } = body as Record<string, unknown>;
  if (typeof storageKey !== "string" || storageKey.length === 0 || storageKey.length > 500) return null;
  if (typeof contentType !== "string" || contentType.length === 0 || contentType.length > 100) return null;
  const picture = agentPicture === undefined ? undefined : agentPictureSpecSchema.safeParse(agentPicture);
  if (picture !== undefined && !picture.success) return null;
  const audio = modelAudio === undefined ? undefined : modelAudioSpecSchema.safeParse(modelAudio);
  if (audio !== undefined && !audio.success) return null;
  return { ...fields, storageKey, contentType, ...(picture?.success === true && { agentPicture: picture.data }), ...(audio?.success === true && { modelAudio: audio.data }) };
}

/**
 * Read a JSON body without throwing.
 * @param request - The request.
 * @returns The body, or null.
 */
async function bodyOf(request: Request): Promise<unknown> {
  return request.json().catch(() => null);
}

/**
 * The id from a path segment, or null when it does not decode.
 * @param segment - The segment.
 * @returns The id.
 */
function idOf(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * `POST /page-reads`.
 * @param request - Our server's request.
 * @param env - The bindings.
 * @returns 202, 400 for a bad body, 401, or 409 when the deadline has passed.
 */
export async function startPageRead(request: Request, env: WebReaderEnv): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const body = await bodyOf(request);
  const fields = startFieldsOf(body);
  const pages = readPagesRequestSchema.safeParse(body);
  if (fields === null || !pages.success) return new Response("Not a page read", { status: 400 });
  if (fields.deadlineAt <= Date.now()) return new Response("Past its deadline", { status: 409 });
  const reader = stubNamed(env.WEB_READER, fields.requestId);
  const started = await reader.startRequest({ ...pages.data, ...fields });
  return started.refused ? new Response("Past its deadline", { status: 409 }) : new Response(null, { status: 202 });
}

/**
 * `GET /page-reads/{id}`.
 * @param request - Our server's request.
 * @param env - The bindings.
 * @param segment - The id's path segment.
 * @returns 200 with the record, 404 once it is gone, or 401.
 */
export async function readPageRead(request: Request, env: WebReaderEnv, segment: string): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const requestId = idOf(segment);
  if (requestId === null) return new Response("Not found", { status: 404 });
  const record = await stubNamed(env.WEB_READER, requestId).requestResult(requestId);
  return record === null ? new Response("Not found", { status: 404 }) : Response.json(record);
}

/**
 * `POST /page-reads/{id}/cancel`.
 * @param request - Our server's request, carrying `{deadlineAt}`.
 * @param env - The bindings.
 * @param segment - The id's path segment.
 * @returns 200, or 401.
 */
export async function cancelPageRead(request: Request, env: WebReaderEnv, segment: string): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const requestId = idOf(segment);
  if (requestId === null) return new Response("Not found", { status: 404 });
  const body = (await bodyOf(request)) as { deadlineAt?: unknown } | null;
  const deadlineAt = typeof body?.deadlineAt === "number" ? body.deadlineAt : undefined;
  await stubNamed(env.WEB_READER, requestId).cancelRequest(requestId, deadlineAt);
  return Response.json({ ok: true });
}

/** The binding the media routes read. */
export interface MediaReadsEnv {
  INGEST_SHARED_SECRET: string;
  MEDIA: DurableObjectNamespace<MediaContainer>;
}

/**
 * `POST /media-reads`.
 * @param request - Our server's request.
 * @param env - The bindings.
 * @returns 202, 400 for a bad body, 401, or 409 when the deadline has passed.
 */
export async function startMediaRead(request: Request, env: MediaReadsEnv): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const start = mediaStartOf(await bodyOf(request));
  if (start === null) return new Response("Not a media read", { status: 400 });
  if (start.deadlineAt <= Date.now()) return new Response("Past its deadline", { status: 409 });
  const object = stubNamed(env.MEDIA, start.storageKey);
  const started = await object.startRequest(start);
  return started.refused ? new Response("Past its deadline", { status: 409 }) : new Response(null, { status: 202 });
}

/**
 * `GET /media-reads/{id}?storageKey=`.
 * @param request - Our server's request.
 * @param env - The bindings.
 * @param segment - The id's path segment.
 * @returns 200 with the record, 400 without a storage key, 404 once it is gone, or 401.
 */
export async function readMediaRead(request: Request, env: MediaReadsEnv, segment: string): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const requestId = idOf(segment);
  const storageKey = new URL(request.url).searchParams.get("storageKey");
  if (requestId === null) return new Response("Not found", { status: 404 });
  if (storageKey === null || storageKey === "") return new Response("storageKey is required", { status: 400 });
  const record = await stubNamed(env.MEDIA, storageKey).requestResult(requestId);
  return record === null ? new Response("Not found", { status: 404 }) : Response.json(record);
}

/**
 * `POST /media-reads/{id}/cancel`: only that request; the container keeps
 * serving the other reads of its file.
 * @param request - Our server's request, carrying `{storageKey, deadlineAt?}`.
 * @param env - The bindings.
 * @param segment - The id's path segment.
 * @returns 200, 400 without a storage key, or 401.
 */
export async function cancelMediaRead(request: Request, env: MediaReadsEnv, segment: string): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const requestId = idOf(segment);
  if (requestId === null) return new Response("Not found", { status: 404 });
  const body = (await bodyOf(request)) as { storageKey?: unknown; deadlineAt?: unknown } | null;
  if (typeof body?.storageKey !== "string" || body.storageKey === "") {
    return new Response("storageKey is required", { status: 400 });
  }
  const deadlineAt = typeof body.deadlineAt === "number" ? body.deadlineAt : undefined;
  await stubNamed(env.MEDIA, body.storageKey).cancelRequest(requestId, deadlineAt);
  return Response.json({ ok: true });
}
