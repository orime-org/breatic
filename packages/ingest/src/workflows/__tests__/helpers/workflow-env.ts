// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Bindings for the inner#2072 Workflows suites, and an upload whose parts have
 * landed.
 *
 * The four Workflows bindings (design 4.6, 4.11; inner#2379) are stand-ins:
 * up_ `UPLOAD_FINISH_WORKFLOW`, ft_ `FETCH_WORKFLOW`, pk_ `PEAKS_WORKFLOW`,
 * md_ `MEDIA_MEASURE_WORKFLOW`. Every other binding is the one `vitest.config.ts` declares.
 */

import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { signUploadTicket, type UploadTicketPayload } from "@breatic/shared";
import worker, { type Env } from "@ingest/index.js";
import { head, type Sample } from "../../../__tests__/helpers/encoder-heads.js";
import { openForTest } from "../../../__tests__/helpers/open-upload.js";
import { fakeWorkflow, type FakeWorkflow } from "./fake-workflow.js";

export const PART_SIZE = 5 * 1024 * 1024;
const FINAL_PART_SIZE = 1024;

/** Bindings with the four stand-in Workflows and what reached each. */
export interface WorkflowEnv {
  env: Env;
  upload: FakeWorkflow;
  fetch: FakeWorkflow;
  peaks: FakeWorkflow;
  measures: FakeWorkflow;
}

/**
 * The suite's bindings plus four fresh stand-in Workflows.
 * @param over - Bindings to replace on top.
 * @returns The bindings and the stand-ins.
 */
export function workflowEnv(over: Partial<Record<string, unknown>> = {}): WorkflowEnv {
  const upload = fakeWorkflow();
  const fetch = fakeWorkflow();
  const peaks = fakeWorkflow();
  const measures = fakeWorkflow();
  const bound = {
    ...env,
    UPLOAD_FINISH_WORKFLOW: upload.binding,
    FETCH_WORKFLOW: fetch.binding,
    PEAKS_WORKFLOW: peaks.binding,
    MEDIA_MEASURE_WORKFLOW: measures.binding,
    ...over,
  } as unknown as Env;
  return { env: bound, upload, fetch, peaks, measures };
}

/** One part as the browser hands it back. */
export interface HeldPart {
  partNumber: number;
  etag: string;
}

/** What the browser holds once its parts have landed. */
export interface SentUpload {
  storageKey: string;
  uploadId: string;
  token: string;
  parts: HeldPart[];
  contentType: string;
}

let seq = 0;

/**
 * Open an upload and send its parts through the Worker, as the browser does.
 * @param e - The bindings the Worker runs with.
 * @param options - What to upload.
 * @param options.sample - Which file the first part opens as.
 * @param options.contentType - The type the ticket signs.
 * @param options.totalParts - How many parts the ticket allows.
 * @param options.send - How many to send; all by default.
 * @param options.ext - The key's extension.
 * @returns What the browser holds.
 * @throws {Error} When a part is refused.
 */
export async function sendParts(
  e: Env,
  options: {
    sample: Sample;
    contentType: string;
    totalParts?: number;
    send?: number;
    ext?: string;
    over?: Partial<UploadTicketPayload>;
  },
): Promise<SentUpload> {
  const totalParts = options.totalParts ?? 1;
  const storageKey = `wf/2026-11-19/${seq++}_${crypto.randomUUID()}.${options.ext ?? "bin"}`;
  const ticket = await signUploadTicket(
    {
      storageKey,
      studioId: "studio-1",
      userId: "user-1",
      totalParts,
      partSize: PART_SIZE,
      contentType: options.contentType,
      expiresAt: Date.now() + 300_000,
      deadlineAt: Date.now() + 7_200_000,
      ...options.over,
    },
    env.INGEST_SHARED_SECRET,
  );
  const session = await openForTest(ticket, e);
  let token = session.token;
  const parts: HeldPart[] = [];
  const leading = head(options.sample);
  for (let n = 1; n <= (options.send ?? totalParts); n += 1) {
    const size = n === totalParts ? FINAL_PART_SIZE : PART_SIZE;
    const body = new Uint8Array(size);
    if (n === 1) body.set(leading.subarray(0, size), 0);
    const ctx = createExecutionContext();
    const response = await worker.fetch(
      new Request(`https://ingest.example.com/uploads/${session.uploadId}/parts/${n}`, {
        method: "PUT",
        headers: { "x-upload-token": token },
        body,
      }),
      e,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    if (response.status !== 200) throw new Error(`part ${n} answered ${response.status}`);
    const landed = await response.json<{ token: string; partNumber: number; etag: string }>();
    token = landed.token;
    parts.push({ partNumber: landed.partNumber, etag: landed.etag });
  }
  return { storageKey, uploadId: session.uploadId, token, parts, contentType: options.contentType };
}

/**
 * Send one request to the Worker.
 * @param e - The bindings.
 * @param request - The request.
 * @returns The answer.
 */
export async function send(e: Env, request: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, e, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

/**
 * SHA-256 of what is stored at a key, as lowercase hex.
 * @param storageKey - The key.
 * @returns The hex digest.
 * @throws {Error} When nothing is stored there.
 */
export async function storedHash(storageKey: string): Promise<string> {
  const stored = await env.BUCKET.get(storageKey);
  if (stored === null) throw new Error(`nothing at ${storageKey}`);
  const digest = await crypto.subtle.digest("SHA-256", await stored.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
