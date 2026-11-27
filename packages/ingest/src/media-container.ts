// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The container that holds ffmpeg (#209 + #210, design §3.3).
 *
 * ffmpeg is what reads an object's media numbers, and ffmpeg cannot run in a
 * Worker — so it runs in a container this Worker starts, beside the bucket,
 * while an up_ instance's step waits on it. Waiting is what lets the report
 * carry the numbers and the cover the first time. A project cover or a studio
 * avatar is finished without the read; its up_ instance reads the numbers
 * afterwards and writes them in a second `upload_media` message, which
 * registration fills onto the row. Starting one
 * and waiting under a deadline is the edge side, in `media-read.ts`, which is
 * also where the vocabulary the two sides share is declared.
 *
 * What runs in there is ffmpeg parsing bytes a user uploaded, so the container
 * is given nothing it could reach with: no credentials, no internet, and one
 * object to read (plus, in an upright run, the one upright copy to write).
 * Three things make that true, and each of them is a separate refusal —
 * `enableInternet` off, so the only ways out are the two handlers below; each
 * serves only the key the run was set up for, so a request for any other key
 * is refused by name; and ffmpeg's own
 * `-protocol_whitelist http,tcp`, so a crafted file cannot even ask for a
 * protocol that reaches elsewhere (#215).
 */

import { Container } from "@cloudflare/containers";
import type { OutboundHandlerContext } from "@cloudflare/containers";
import { askedKey } from "@ingest/object-url.js";
import { serveOneObject } from "@ingest/media-object-route.js";
import { writeStreamedObject } from "@ingest/stored-object.js";
import {
  UPRIGHT_HEIGHT_HEADER,
  UPRIGHT_WIDTH_HEADER,
  WRITE_UPRIGHT,
  type UprightWriteGrant,
} from "@ingest/upright-run.js";
import { PROBE_PORT } from "@ingest/probe-answer.js";
import {
  SERVE_OBJECT,
  type MediaEnv,
  type ServeOneKey,
} from "@ingest/media-read.js";
import type { AgentPictureSpec } from "@breatic/shared";
import { noteFailure } from "@ingest/error-monitoring.js";
import { ReadRequests, type ReadStart } from "@ingest/read-requests.js";
import type { ReadRequestRecord } from "@ingest/read-request-transition.js";
import { readForAgent } from "@ingest/stored-finish.js";

/**
 * How long an idle instance is kept before it is stopped.
 *
 * An instance serves one upload, so once it has answered there is nothing left
 * for it to be kept warm for: the key it is named after carries a uuid and is
 * never asked about twice. A re-delivered finish for a video answers out of the
 * frame already standing; for an image or an audio file, which ask for no
 * cover, it runs again — either way the instance serves one delivery, not a
 * stream of them. Every second past the answer holds one of the instances a
 * deployment may run at once against an upload that will never come.
 *
 * What an instance is held for is the run itself, and the library covers that
 * on its own: a request in flight renews the timeout whatever this says.
 */
export const IDLE_BEFORE_STOP = "10s";

/**
 * The container that holds ffprobe and ffmpeg.
 *
 * One instance per storage key, which is what makes the outbound handler's
 * authorisation per-key: the key is set on the instance, and an instance
 * serves one upload. The cost is a cold start per upload rather than a warm
 * pool; a pool would mean an instance whose handler is authorised for one key
 * while another upload's bytes are being parsed in it.
 */
export class MediaContainer extends Container<MediaEnv> {
  defaultPort = PROBE_PORT;

  sleepAfter = IDLE_BEFORE_STOP;

  /**
   * No route out but the handler below. Every other host the runtime is asked
   * for is refused by the proxy rather than reaching the network.
   */
  enableInternet = false;

  /**
   * Carries that refusal to HTTPS as well.
   *
   * The line above is what makes the refusal true; this decides where it
   * happens. Without it an HTTPS attempt fails at the network with nothing
   * having judged it; with it the same attempt reaches the proxy, which
   * refuses it by the same rule as every other host.
   */
  interceptHttps = true;

  /** The Agent read requests this object holds (inner#2072 design 4.5). */
  private readonly reads: ReadRequests;

  /**
   * Keep the requests, and fail those a previous run left running.
   * @param ctx - The object's state.
   * @param env - The bindings.
   */
  constructor(ctx: ConstructorParameters<typeof Container<MediaEnv>>[0], env: MediaEnv) {
    super(ctx, env);
    // One container serves every reader of this key: cancelling one read
    // leaves it running, and it stops itself once idle.
    this.reads = new ReadRequests(ctx, env, "media", {
      schedule: (when, method, payload) => this.schedule(when instanceof Date ? when : new Date(when), method, payload),
      stopContainer: async () => undefined,
    });
    void ctx.blockConcurrencyWhile(() => this.reads.failInterrupted());
  }

  /**
   * Start an Agent read under its request id; it runs after this returns and
   * ends with a completion message.
   * @param input - The request id, waiter, deadline and retention, and what to read.
   * @returns Whether the start was refused (its deadline passed).
   */
  async startRequest(input: MediaReadStart): Promise<{ refused: boolean }> {
    const next = await this.reads.start(input);
    if (next.refused) return { refused: true };
    if (next.effects.includes("startContainer")) this.ctx.waitUntil(this.runRead(input));
    return { refused: false };
  }

  /**
   * One request's record.
   * @param requestId - The request.
   * @returns It, or null once it is gone.
   */
  async requestResult(requestId: string): Promise<ReadRequestRecord | null> {
    return this.reads.result(requestId);
  }

  /**
   * Cancel one request; the container keeps serving the others.
   * @param requestId - The request.
   * @param deadlineAt - Its deadline, for a cancel that comes first.
   * @returns Nothing.
   */
  async cancelRequest(requestId: string, deadlineAt?: number): Promise<void> {
    await this.reads.cancel(requestId, deadlineAt ?? Date.now());
  }

  /**
   * A request's deadline.
   * @param payload - The request.
   * @param payload.requestId - Its id.
   * @returns Nothing.
   */
  async readDeadline(payload: { requestId: string }): Promise<void> {
    await this.reads.apply(payload.requestId, { type: "deadline" });
  }

  /**
   * The end of a request's result retention.
   * @param payload - The request.
   * @param payload.requestId - Its id.
   * @returns Nothing.
   */
  async readRetention(payload: { requestId: string }): Promise<void> {
    await this.reads.apply(payload.requestId, { type: "retentionEnded" });
  }

  /**
   * Try a request's failed message write again.
   * @param payload - The request.
   * @param payload.requestId - Its id.
   * @returns Nothing.
   */
  async readAnnounceRetry(payload: { requestId: string }): Promise<void> {
    await this.reads.retryAnnounce(payload.requestId);
  }

  /**
   * Run one read through this object and record how it ended.
   * @param input - The request.
   * @returns Nothing.
   */
  private async runRead(input: MediaReadStart): Promise<void> {
    try {
      const result = await readForAgent(this.env, this, input);
      await this.reads.apply(input.requestId, { type: "read", result });
    } catch (err) {
      noteFailure("ingest_media_read_request_failed", { requestId: input.requestId, storageKey: input.storageKey }, err);
      await this.reads.apply(input.requestId, { type: "readFailed", reason: "read_failed" });
    }
  }
}

/** An Agent media read request. */
export interface MediaReadStart extends ReadStart {
  storageKey: string;
  contentType: string;
  agentPicture?: AgentPictureSpec;
}

/**
 * Answer the container's reads, for the one key its run is about.
 * @param request - What the container asked for.
 * @param env - The Worker's bindings, which is where the bucket is.
 * @param ctx - The instance's context, carrying the key it was started for.
 * @returns The object, a range of it, or a refusal.
 */
function serveObject(
  request: Request,
  env: MediaEnv,
  ctx: OutboundHandlerContext<ServeOneKey>,
): Promise<Response> {
  return serveOneObject(request, env.BUCKET, ctx.params.key);
}

/** The size of every part of an upright copy but the last. */
const UPRIGHT_PART_SIZE = 8 * 1024 * 1024;

/**
 * A pixel size the container stated, as the object's metadata holds it.
 * @param stated - The header's value.
 * @returns The value, or null when it is not a positive integer.
 */
function pixelsStated(stated: string | null): string | null {
  return stated !== null && /^[1-9]\d{0,9}$/.test(stated) ? stated : null;
}

/**
 * Take the upright picture the container turned, and store it at the one key
 * this run was set up to write (inner#1367 §4.4).
 *
 * The pixel size the container measured goes onto the object, so a
 * re-delivery of the finish answers the copy's size from the object without
 * turning it again; it starts a run only to cut a preview that is missing.
 * @param request - The container's PUT.
 * @param env - The Worker's bindings, which is where the bucket is.
 * @param ctx - The instance's context, carrying what it may write.
 * @returns 200 once stored; 403 for another key; 413 over the ceiling.
 */
export async function writeUpright(
  request: Request,
  env: MediaEnv,
  ctx: OutboundHandlerContext<UprightWriteGrant>,
): Promise<Response> {
  const grant = ctx.params;
  if (request.method !== "PUT" || request.body === null) {
    return new Response("Not allowed", { status: 405 });
  }
  const asked = askedKey(request);
  if (asked !== grant.key) return new Response("Not this object", { status: 403 });

  const width = pixelsStated(request.headers.get(UPRIGHT_WIDTH_HEADER));
  const height = pixelsStated(request.headers.get(UPRIGHT_HEIGHT_HEADER));
  const stored = await writeStreamedObject(env.BUCKET, grant.key, request.body, {
    contentType: grant.contentType,
    customMetadata: {
      ...(width !== null && { width }),
      ...(height !== null && { height }),
    },
    partSize: UPRIGHT_PART_SIZE,
    maxBytes: grant.maxBytes,
  });
  if (stored === "over_cap") return new Response("Too large", { status: 413 });
  return new Response(null, { status: 200 });
}

MediaContainer.outboundHandlers = {
  [SERVE_OBJECT]: serveObject,
  [WRITE_UPRIGHT]: writeUpright,
};
