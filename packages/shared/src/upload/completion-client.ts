// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Our services' side of the ingest Worker's keyed routes for work that ends
 * in a completion message (inner#2072): creating, reading
 * and terminating Workflows instances, pulling and acknowledging
 * messages, and the Agent's page and media read requests. Every call carries
 * the shared secret; none waits for the work itself.
 */

import type { AgentPictureSpec } from "@shared/upload/agent-picture-types.js";
import type { ModelAudioSpec } from "@shared/upload/model-audio-types.js";
import { readPagesAnswerSchema, type ReadPagesAnswer, type ReadPagesRequest } from "@shared/agent/read-pages.js";
import {
  completionPullResponseSchema,
  type CompletionAckRequest,
  type CompletionPullRequest,
  type LeasedCompletion,
  type HalfWidthRoll,
  type ModelStepOutput,
} from "@shared/upload/completion.js";
import type { CompletionWaiter } from "@shared/upload/completion-waiter.js";
import {
  UploadHttpError,
  askWorker,
  tellWorker,
  type HeldUpload,
  type IngestRun,
  type StoredMediaRead,
} from "@shared/upload/ingest-client.js";

/**
 * Headers every keyed call carries.
 * @param secret - The shared secret.
 * @returns The headers.
 */
function keyed(secret: string): Record<string, string> {
  return { "x-ingest-secret": secret, "content-type": "application/json" };
}

/**
 * Create an instance that finishes an object. One that is to roll its picture
 * half its width (inner#1696) is accepted only by an answer saying it will: a
 * Worker that cannot reads past the field and would store the picture unrolled.
 * @param url - The route.
 * @param init - Method, headers and body.
 * @param rollHalfWidth - How the request asks for the picture rolled, when it does.
 * @returns Nothing, once the instance exists.
 * @throws {UploadHttpError} When the Worker refused the request, the platform the create, or the answer does not say it will roll.
 */
async function startFinishing(url: string, init: RequestInit, rollHalfWidth: HalfWidthRoll | undefined): Promise<void> {
  // The instance id comes from the storage key: a repeat meets the first one.
  if (rollHalfWidth === undefined) return tellWorker(url, init, { replaySafe: true });
  const answered = await askWorker<{ rollHalfWidth?: unknown }>(url, init, { replaySafe: true });
  if (answered.rollHalfWidth !== true) throw new UploadHttpError(501);
}

/**
 * Ask the ingest Worker to finish an upload: it checks the parts and creates
 * the up_ instance, answering at once (inner#2072).
 * @param baseUrl - The ingest Worker's base address.
 * @param held - The upload id, newest token and part receipts.
 * @param secret - The shared secret.
 * @param run - The finish parameters the instance is created with, and, for a
 *   model run's output, the queue job its messages wake (inner#2072), and
 *   how to roll it half its width (inner#1696).
 * @returns Nothing, once the instance exists.
 * @throws {UploadHttpError} 400/409 when the parts or receipts do not match;
 *   429/503 when the platform refused the create.
 */
export async function startUploadFinishAtIngest(
  baseUrl: string,
  held: HeldUpload,
  secret: string,
  run: IngestRun & { budgetMs: number; deferMediaRead?: boolean; retentionMs?: number; waiter?: CompletionWaiter; rollHalfWidth?: HalfWidthRoll },
): Promise<void> {
  await startFinishing(
    `${baseUrl}/uploads/${held.uploadId}/complete`,
    {
      method: "POST",
      headers: { ...keyed(secret), "x-upload-token": held.token },
      body: JSON.stringify({
        parts: held.parts,
        coverKey: run.coverKey,
        deadlineAt: run.deadlineAt,
        budgetMs: run.budgetMs,
        limits: run.limits,
        ...(run.deferMediaRead === true && { deferMediaRead: true }),
        ...(run.retentionMs !== undefined && { retentionMs: run.retentionMs }),
        ...(run.waiter !== undefined && { waiter: run.waiter }),
        ...(run.rollHalfWidth !== undefined && { rollHalfWidth: run.rollHalfWidth }),
      }),
    },
    run.rollHalfWidth,
  );
}

/** A link pull to start: the upload ticket, the link and how to finish it. */
export interface FetchStart {
  /** The key the ticket names; the Worker takes it from the verified ticket. */
  storageKey: string;
  ticket: string;
  url: string;
  deadlineAt: number;
  /**
   * The two-hour budget (`default_budget_ms`, inner#1367) the instance's own
   * later work, the waveform read it starts, is held to from its own start.
   */
  budgetMs: number;
  coverKey?: string;
  limits?: unknown;
  /** An Agent turn's inbox; absent for a canvas paste. */
  waiter?: CompletionWaiter;
  retentionMs?: number;
  /** The planned tool's model step this pull lands on, written back into its message. */
  stepOutput?: ModelStepOutput;
  /** Store the picture rolled half its width, where an upright copy goes (inner#1696). */
  rollHalfWidth?: HalfWidthRoll;
}

/**
 * Create the ft_ instance that pulls a link (inner#2072).
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param request - The ticket, the link and how to finish it.
 * @returns Nothing, once the instance exists.
 * @throws {UploadHttpError} When the Worker refused the request or the platform the create.
 */
export async function startFetchAtIngest(baseUrl: string, secret: string, request: FetchStart): Promise<void> {
  const { ticket, storageKey: _named, ...body } = request;
  await startFinishing(
    `${baseUrl}/workflows/ft`,
    { method: "POST", headers: { ...keyed(secret), "x-upload-ticket": ticket }, body: JSON.stringify(body) },
    request.rollHalfWidth,
  );
}

/** One more read of a stored object whose media could not be read when it was stored (inner#2379). */
export interface MediaMeasureStart {
  storageKey: string;
  /** The type the ledger holds. */
  contentType: string;
  /** Where a video's cover goes. */
  coverKey?: string;
  /** The due time this read was claimed at, in epoch ms: it names the instance with the key. */
  dueAt: number;
  /** The budget (`default_budget_ms`, inner#1367) the read is held to from its own start. */
  budgetMs: number;
}

/**
 * Create the md_ instance that reads a stored object's media again.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param request - The object and the due time.
 * @returns Nothing, once the instance exists.
 * @throws {UploadHttpError} When the Worker refused the request or the platform the create.
 */
export async function startMediaMeasureAtIngest(baseUrl: string, secret: string, request: MediaMeasureStart): Promise<void> {
  await tellWorker(
    `${baseUrl}/media-measures`,
    { method: "POST", headers: keyed(secret), body: JSON.stringify(request) },
    { replaySafe: true },
  );
}

/** A Workflows instance's state as the status route answers it. */
export type WorkflowInstanceReading =
  | { found: false }
  | {
      found: true;
      status: "queued" | "running" | "paused" | "waiting" | "waitingForPause" | "errored" | "terminated" | "complete" | "unknown";
      /** The last message body, once complete. */
      output?: unknown;
    };

/**
 * Read an instance's state.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param instanceId - The instance.
 * @returns Its state, or not found when it does not exist or is past retention.
 * @throws {UploadHttpError} When the route failed.
 */
export async function readWorkflowInstanceAtIngest(
  baseUrl: string,
  secret: string,
  instanceId: string,
): Promise<WorkflowInstanceReading> {
  try {
    const answered = await askWorker<{ status: string; output?: unknown }>(
      `${baseUrl}/workflows/${instanceId}`,
      { method: "GET", headers: keyed(secret) },
      { replaySafe: true },
    );
    const status = answered.status as Extract<WorkflowInstanceReading, { found: true }>["status"];
    return { found: true, status, ...(answered.output !== undefined && { output: answered.output }) };
  } catch (err) {
    if (err instanceof UploadHttpError && err.status === 404) return { found: false };
    throw err;
  }
}

/**
 * Terminate an instance; one that already ended or never existed counts as terminated.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param instanceId - The instance.
 * @returns Nothing.
 * @throws {UploadHttpError} When the route failed.
 */
export async function terminateWorkflowInstanceAtIngest(baseUrl: string, secret: string, instanceId: string): Promise<void> {
  await tellWorker(`${baseUrl}/workflows/${instanceId}/terminate`, { method: "POST", headers: keyed(secret) }, { replaySafe: true });
}

/** What a pull answers. */
export interface CompletionPullResponse {
  messages: LeasedCompletion[];
}

/**
 * Lease completion messages from one outbox, holding an empty pull up to `wait_ms`.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param request - The outbox, batch size, lease and wait.
 * @param signal - Stops a pull a stopping loop no longer wants.
 * @returns The leased messages.
 * @throws {UploadHttpError} When the route failed.
 */
export async function pullCompletionsAtIngest(
  baseUrl: string,
  secret: string,
  request: CompletionPullRequest,
  signal?: AbortSignal,
): Promise<CompletionPullResponse> {
  const answered = await askWorker<unknown>(
    `${baseUrl}/completions/pull`,
    { method: "POST", headers: keyed(secret), body: JSON.stringify(request) },
    // A repeat leases what the first did not; nothing is lost either way.
    { replaySafe: true, ...(signal !== undefined && { bound: { signal } }) },
  );
  return completionPullResponseSchema.parse(answered);
}

/**
 * Acknowledge and retry leases on one outbox.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param request - The outbox, the acknowledged leases and the retried ones.
 * @returns Nothing.
 * @throws {UploadHttpError} When the route failed.
 */
export async function ackCompletionsAtIngest(baseUrl: string, secret: string, request: CompletionAckRequest): Promise<void> {
  await tellWorker(
    `${baseUrl}/completions/ack`,
    { method: "POST", headers: keyed(secret), body: JSON.stringify(request) },
    { replaySafe: true },
  );
}

/** The result route said the request is still running; the turn checks again later. */
export class ReadRequestRunning extends Error {
  /** Name the condition. */
  constructor() {
    super("The read request is still running");
    this.name = "ReadRequestRunning";
  }
}

/** A read request's record as its result route answers it. */
export interface ReadRequestRecord {
  state: string;
  result: unknown;
  failure: string | null;
}

/**
 * Turn a read request's record into its result.
 * @param record - The record.
 * @returns The result, once done.
 * @throws {ReadRequestRunning} When it is still running.
 * @throws {UploadHttpError} When it failed or was cancelled; a reader that
 *   never started answers 503 `reader_not_started`, as the old route did.
 */
function resultOf(record: ReadRequestRecord): unknown {
  if (record.state === "running") throw new ReadRequestRunning();
  if (record.state === "done") return record.result;
  throw readRequestFailure(record.failure);
}

/**
 * The error a read request that failed or was cancelled ends in, from its
 * result route or its completion message alike.
 * @param failure - Why it ended, when it said.
 * @returns The error: 503 `reader_not_started` for a reader that never
 *   started, as the old route answered, 502 for anything else.
 */
export function readRequestFailure(failure: string | null | undefined): UploadHttpError {
  return failure === "reader_not_started" ? new UploadHttpError(503, "reader_not_started") : new UploadHttpError(502, null);
}

/**
 * Start an Agent page read under its request id (inner#2072).
 * A turn that stops meanwhile cancels the read once it is under way, so the start itself always completes.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param request - The pages, the request id, the turn's inbox waiter and the retention.
 * @returns Nothing, once the read is under way.
 * @throws {UploadHttpError} 409 when its deadline passed, or when the route failed.
 */
export async function startPageReadAtIngest(
  baseUrl: string,
  secret: string,
  request: ReadPagesRequest & { requestId: string; waiter: CompletionWaiter; retentionMs?: number },
): Promise<void> {
  await tellWorker(
    `${baseUrl}/page-reads`,
    { method: "POST", headers: keyed(secret), body: JSON.stringify(request) },
    // The request id names the reader: a repeat meets the first one.
    { replaySafe: true },
  );
}

/**
 * Read a page read's record by its request id.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param request - The request id.
 * @param request.requestId - Its id.
 * @returns The record, however the read stands.
 * @throws {UploadHttpError} When the route failed or the request is gone (404).
 */
export async function readPageReadAtIngest(
  baseUrl: string,
  secret: string,
  request: { requestId: string },
): Promise<ReadRequestRecord> {
  return askWorker<ReadRequestRecord>(
    `${baseUrl}/page-reads/${encodeURIComponent(request.requestId)}`,
    { method: "GET", headers: keyed(secret) },
    { replaySafe: true },
  );
}

/**
 * The pages a page read's record holds.
 * @param record - The record.
 * @returns The pages, once done.
 * @throws {ReadRequestRunning} When it is still running.
 * @throws {UploadHttpError} When it failed or was cancelled.
 */
export function pageReadResultOf(record: ReadRequestRecord): ReadPagesAnswer {
  return readPagesAnswerSchema.parse(resultOf(record));
}

/**
 * Cancel a page read.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param request - The request id and, for a cancel that may come first, its deadline.
 * @param request.requestId - Its id.
 * @param request.deadlineAt - Its deadline.
 * @returns Nothing.
 * @throws {UploadHttpError} When the route failed.
 */
export async function cancelPageReadAtIngest(
  baseUrl: string,
  secret: string,
  request: { requestId: string; deadlineAt?: number },
): Promise<void> {
  await tellWorker(
    `${baseUrl}/page-reads/${encodeURIComponent(request.requestId)}/cancel`,
    {
      method: "POST",
      headers: keyed(secret),
      body: JSON.stringify(request.deadlineAt === undefined ? {} : { deadlineAt: request.deadlineAt }),
    },
    { replaySafe: true },
  );
}

/**
 * Start a media read under its request id (inner#2072): an Agent's, or the worker's for a copy of a run's file (inner#2134).
 * A turn that stops meanwhile cancels the read once it is under way, so the start itself always completes.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param request - The read.
 * @param request.requestId - Names the read; a repeat meets the first.
 * @param request.waiter - The turn's inbox, or the worker's job.
 * @param request.storageKey - The object to read.
 * @param request.contentType - What the object is stored as.
 * @param request.deadlineAt - When the read runs out, epoch ms.
 * @param request.agentPicture - The Agent JPEG to make, when one is wanted.
 * @param request.modelAudio - The MP3 copy to make, when one is wanted.
 * @param request.retentionMs - How long the Worker keeps the request's record and message.
 * @returns Nothing, once the read is under way.
 * @throws {UploadHttpError} 409 when its deadline passed, or when the route failed.
 */
export async function startMediaReadAtIngest(
  baseUrl: string,
  secret: string,
  request: {
    requestId: string;
    waiter: CompletionWaiter;
    storageKey: string;
    contentType: string;
    deadlineAt: number;
    agentPicture?: AgentPictureSpec;
    modelAudio?: ModelAudioSpec;
    retentionMs?: number;
  },
): Promise<void> {
  await tellWorker(
    `${baseUrl}/media-reads`,
    { method: "POST", headers: keyed(secret), body: JSON.stringify(request) },
    { replaySafe: true },
  );
}

/**
 * Read a media read's record.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param request - The object and the request id.
 * @param request.storageKey - The object.
 * @param request.requestId - The request.
 * @returns The record, however the read stands.
 * @throws {UploadHttpError} When the route failed or the request is gone (404).
 */
export async function readMediaReadAtIngest(
  baseUrl: string,
  secret: string,
  request: { storageKey: string; requestId: string },
): Promise<ReadRequestRecord> {
  return askWorker<ReadRequestRecord>(
    `${baseUrl}/media-reads/${encodeURIComponent(request.requestId)}?storageKey=${encodeURIComponent(request.storageKey)}`,
    { method: "GET", headers: keyed(secret) },
    { replaySafe: true },
  );
}

/**
 * The numbers and the facts of the JPEG or the MP3 a media read's record holds.
 * @param record - The record.
 * @returns Them, once done.
 * @throws {ReadRequestRunning} When it is still running.
 * @throws {UploadHttpError} When it failed or was cancelled.
 */
export function mediaReadResultOf(record: ReadRequestRecord): StoredMediaRead {
  return resultOf(record) as StoredMediaRead;
}

/**
 * Cancel one media read; the object keeps serving the other reads of its file.
 * @param baseUrl - The ingest Worker's base address.
 * @param secret - The shared secret.
 * @param request - The object and the request id.
 * @param request.storageKey - The object.
 * @param request.requestId - The request.
 * @param request.deadlineAt - Its deadline, for a cancel that may come first.
 * @returns Nothing.
 * @throws {UploadHttpError} When the route failed.
 */
export async function cancelMediaReadAtIngest(
  baseUrl: string,
  secret: string,
  request: { storageKey: string; requestId: string; deadlineAt?: number },
): Promise<void> {
  await tellWorker(
    `${baseUrl}/media-reads/${encodeURIComponent(request.requestId)}/cancel`,
    {
      method: "POST",
      headers: keyed(secret),
      body: JSON.stringify({ storageKey: request.storageKey, ...(request.deadlineAt !== undefined && { deadlineAt: request.deadlineAt }) }),
    },
    { replaySafe: true },
  );
}
