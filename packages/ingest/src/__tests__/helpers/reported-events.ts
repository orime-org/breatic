// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the real Sentry SDK sent, read back off the fetch stand-in.
 *
 * The DSN points at a host the fetch stand-in (`fetch-stub.ts`) answers, so an assertion is about
 * the envelope the SDK actually posted. The SDK keeps one client per isolate,
 * made from the settings of the first request it sees, so every request a
 * test file sends carries the same settings.
 */

import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import * as Sentry from "@sentry/cloudflare";
import type { UploadTicketPayload } from "@breatic/shared";
import worker, { type Env } from "@ingest/index.js";
import { monitoringOptions } from "@ingest/error-monitoring.js";
import { pullIntoUpload, type PullOutcome } from "@ingest/fetch-into-upload.js";
import { finishUpload, type FinishOutcome } from "@ingest/stored-finish.js";
import { cloudflareObjectStore } from "@ingest/platform/cloudflare/object-store.js";
import { ask, mint, openForTest, type OpenAnswer } from "./open-upload.js";
import { answer } from "./fetch-stub.js";

const SENTRY_ORIGIN = "https://sentry.test.example";
const DSN = "https://publickey@sentry.test.example/1";

/** Where the source a test pulls from lives. */
export const SOURCE_ORIGIN = "https://provider.test.example";

/** The path of that source. */
export const SOURCE_PATH = "/results/out.png";

/** The release every request reports under. */
export const SHA = "4ca3e774ad2bb6b8f9406579ddc4bb611e5037a0";

/** One event out of a Sentry envelope. */
export interface SentEvent {
  release?: string;
  environment?: string;
  message?: string;
  fingerprint?: string[];
  tags?: Record<string, string>;
  exception?: { values: { value?: string }[] };
  request?: { headers?: Record<string, string> };
  contexts?: Record<string, Record<string, unknown>>;
}

/** The monitoring settings every request runs under. */
export const MONITORED: Pick<Env, "SENTRY_DSN" | "SENTRY_RELEASE" | "SENTRY_ENVIRONMENT"> = {
  SENTRY_DSN: DSN,
  SENTRY_RELEASE: SHA,
  SENTRY_ENVIRONMENT: "production",
};

let envelopes: string[] = [];
let seq = 0;

/**
 * Start catching what the SDK posts, forgetting what earlier tests caught.
 * Call it from `beforeEach`, after `stubFetch()`.
 */
export function catchEnvelopes(): void {
  envelopes = [];
  answer(
    { origin: SENTRY_ORIGIN, path: (path) => path.startsWith("/api/1/envelope/"), method: "POST" },
    async (request) => {
      envelopes.push(await request.text());
      return new Response("{}", { status: 200 });
    },
    { persist: true },
  );
}

/**
 * The events the SDK sent, read out of the envelopes it posted.
 * @returns Every event item, in the order sent.
 */
export function sentEvents(): SentEvent[] {
  return envelopes.flatMap((envelope) => {
    const lines = envelope.split("\n").filter((line) => line.length > 0);
    const events: SentEvent[] = [];
    for (let i = 1; i + 1 < lines.length; i += 2) {
      const header = JSON.parse(lines[i] ?? "{}") as { type?: string };
      if (header.type === "event") events.push(JSON.parse(lines[i + 1] ?? "{}") as SentEvent);
    }
    return events;
  });
}

/**
 * The envelopes the SDK posted, as raw text.
 * @returns Every envelope, in the order sent.
 */
export function sentEnvelopes(): string[] {
  return [...envelopes];
}

/**
 * Send `POST /uploads` with exactly the given headers, under the monitoring
 * settings.
 * @param headers - The request headers.
 * @returns The status and, on a 200, the upload id and token.
 */
export async function askUploads(headers: Record<string, string>): Promise<OpenAnswer> {
  return ask(headers, { ...env, ...MONITORED });
}

/** How a pull and the finish after it ended. */
export type Pulled = FinishOutcome | Extract<PullOutcome, { ok: false }>;

/**
 * Pull the source into a fresh key and finish what landed, as the ft_
 * instance's `fetch` and `finish` steps do (inner#2072 design 4.6), inside the
 * Sentry scope the Worker's fetch handler opens under the monitoring settings.
 * `/fetch` is gone; the scope is what lets a failure the two functions note be
 * reported, so what is asserted is which failures are reported and which are
 * only logged.
 * @param over - Ticket fields to override.
 * @returns How the pull and its finish ended.
 * @throws {Error} When the scope ran nothing.
 */
export async function pull(over: Partial<UploadTicketPayload> = {}): Promise<Pulled> {
  const ticket: UploadTicketPayload = {
    storageKey: `image/2026-10-06/${seq++}_reported.png`,
    studioId: "studio-1",
    userId: "user-1",
    totalParts: 4,
    partSize: 5 * 1024 * 1024,
    contentType: "image/png",
    expiresAt: Date.now() + 300_000,
    deadlineAt: Date.now() + 7_200_000,
    ...over,
  };
  let outcome: Pulled | null = null;
  const reporting = Sentry.withSentry((bound: Env) => monitoringOptions(bound), {
    async fetch(_request: Request, bound: Env, _ctx: ExecutionContext): Promise<Response> {
      const run = { ...bound, store: cloudflareObjectStore(bound.BUCKET) };
      const pulled = await pullIntoUpload(run, ticket, `${SOURCE_ORIGIN}${SOURCE_PATH}`);
      outcome = pulled.ok
        ? await finishUpload(run, {
          storageKey: ticket.storageKey,
          uploadId: pulled.uploadId,
          contentType: pulled.contentType,
          parts: pulled.parts,
          deadlineAt: null,
          limits: null,
        })
        : pulled;
      return new Response("done");
    },
  } satisfies ExportedHandler<Env>);
  const ctx = createExecutionContext();
  const response = await reporting.fetch(
    new Request("https://ingest.example.com/pull", { method: "POST" }),
    { ...env, ...MONITORED },
    ctx,
  );
  // Read as every caller reads it: the SDK holds a plain-text answer as a
  // stream and sends its events once the body has been read.
  await response.text();
  await waitOnExecutionContext(ctx);
  if (outcome === null) throw new Error("the pull did not run");
  return outcome;
}

/**
 * Open an upload the way our server does, under the monitoring settings.
 * @returns The upload's id and the token its first part carries.
 */
export async function openUpload(): Promise<{ uploadId: string; token: string }> {
  const { ticket } = await mint();
  return openForTest(ticket, { ...env, ...MONITORED });
}

/**
 * Send one part whose body is the given stream.
 * @param upload - The upload the part belongs to.
 * @param upload.uploadId - Its id.
 * @param upload.token - The token the part carries.
 * @param body - What the part sends.
 * @returns The Worker's answer, its body already read.
 */
export async function sendPart(
  upload: { uploadId: string; token: string },
  body: ReadableStream<Uint8Array>,
): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request(`https://ingest.example.com/uploads/${upload.uploadId}/parts/1`, {
      method: "PUT",
      headers: { "x-upload-token": upload.token },
      body,
      duplex: "half",
    } as RequestInit),
    { ...env, ...MONITORED },
    ctx,
  );
  await response.text();
  await waitOnExecutionContext(ctx);
  return response;
}
