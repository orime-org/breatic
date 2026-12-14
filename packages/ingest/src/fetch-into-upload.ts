// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pull a link straight into storage (#181, lane ③; inner#2072 design 4.6).
 *
 * An AIGC provider hands back a link that expires, and a user can hand us one
 * of their own; the bytes behind either never need to touch our servers.
 * Pulling them here keeps them inside Cloudflare's network, where the wait
 * costs no CPU time and the egress is free. The ft_ instance's `fetch` step
 * calls this; finishing what landed is `finishUpload`'s.
 */

import {
  httpRequest,
  isUploadableMediaType,
  reduceMediaType,
  type IngestFailureCode,
  type UploadTicketPayload,
} from "@breatic/shared";
import type { PlatformEnv } from "@ingest/platform/types.js";
import { noted, noteFailure } from "@ingest/error-monitoring.js";
import { SOURCE_USER_AGENT } from "@ingest/source-request.js";
import { SourceReadError, unlessEmpty, writeStreamAsParts, type RecordedPart } from "@ingest/stored-object.js";

/**
 * What pulling a link ended as: the multipart upload it wrote, or for an empty
 * source the whole empty object it wrote (`uploadId` null, no parts), or why
 * it did not.
 */
export type PullOutcome =
  | { ok: true; uploadId: string | null; contentType: string; parts: RecordedPart[] }
  | { ok: false; code: IngestFailureCode; message: string; status: number; refused: boolean };

/**
 * What this object will be stored and served as, or null when it may not be
 * stored at all.
 *
 * A ticket that asks for the source's own type is one a caller opened with
 * nothing but an address: it had no bytes to declare a type from, so the type
 * on the ticket is a placeholder and only the source's answer is truthful.
 * Every other ticket keeps what it signed — a task type's output is decided
 * before a byte moves, and the key's extension comes from the same place.
 * @param ticket - The verified ticket.
 * @param upstream - The source's response, headers already in.
 * @returns The type to store under, or null to refuse the transfer.
 */
function storedTypeFor(ticket: UploadTicketPayload, upstream: Response): string | null {
  if (ticket.typeFromSource !== true) return ticket.contentType;
  const declared = reduceMediaType(upstream.headers.get("content-type"));
  return isUploadableMediaType(declared) ? declared : null;
}

/**
 * A failure of the pull. `refused` marks the ones that are the source's or the
 * link's (unreachable, a kind we do not take, past what the ticket allows),
 * which no retry changes; a write of ours that failed is not one.
 * @param code - Which failure this is.
 * @param message - What a person reading it sees.
 * @param status - The status the old route answered.
 * @param refused - Whether a retry cannot change it.
 * @returns The failure.
 */
function pullFailed(code: IngestFailureCode, message: string, status: number, refused: boolean): PullOutcome {
  return { ok: false, code, message, status, refused };
}

/**
 * Pull a link into a multipart upload under the ticket's key.
 * @param env - The bindings and the platform's store; on a platform that
 *   checks addresses itself also the dispatcher every connection of the pull goes through (design 4.6).
 * @param ticket - The verified upload ticket, which names the key, the part
 *   layout and the type.
 * @param source - The https link.
 * @returns The written upload, or why it was not written.
 */
export async function pullIntoUpload(env: PlatformEnv, ticket: UploadTicketPayload, source: string): Promise<PullOutcome> {
  const { storageKey, partSize, totalParts } = ticket;
  // A link the user handed us rather than one a provider answered with. Its
  // failures are the user's to act on and are logged without being reported.
  const fromUser = { userInput: ticket.typeFromSource === true };

  // The transport's three sends are this read's one retry layer; the ft_ step
  // around it is not retried.
  const init: RequestInit & { dispatcher?: object } = {
    headers: { "user-agent": SOURCE_USER_AGENT },
    ...(env.sourceDispatcher !== undefined && { dispatcher: env.sourceDispatcher }),
  };
  const upstream = await httpRequest(source, init, { replaySafe: true }).catch(
    noted("ingest_source_unreachable", { storageKey }, fromUser),
  );
  if (upstream === null || !upstream.ok || upstream.body === null) {
    if (upstream !== null && !upstream.ok) {
      noteFailure("ingest_source_refused", { storageKey, status: upstream.status }, undefined, fromUser);
    }
    return pullFailed("source_unreachable", "Could not read the source", 502, true);
  }

  const storedType = storedTypeFor(ticket, upstream);
  if (storedType === null) {
    noteFailure(
      "ingest_source_type_refused",
      { storageKey, declared: upstream.headers.get("content-type") },
      undefined,
      fromUser,
    );
    return pullFailed("unsupported_type", "The source is not an uploadable kind", 415, true);
  }

  // An empty source is one whole empty object, never an upload of an empty
  // part (inner#2181 design 4.3 row 9); the finish then measures it as it stands.
  const body = await unlessEmpty(upstream.body).catch((err: unknown) => {
    noteFailure("ingest_source_read_failed", { storageKey }, err, fromUser);
    return "source_failed" as const;
  });
  if (body === "source_failed") return pullFailed("source_unreachable", "Could not read the source", 502, true);
  if (body === null) {
    const empty = await env.store.put(storageKey, new Uint8Array(0), { contentType: storedType })
      .catch(noted("ingest_source_write_failed", { storageKey }));
    if (empty === null) return pullFailed("store_failed", "Could not store the source", 502, false);
    return { ok: true, uploadId: null, contentType: storedType, parts: [] };
  }

  const created = await env.store.createMultipart(storageKey, { contentType: storedType }).catch(noted("ingest_source_open_failed", { storageKey }));
  if (created === null) return pullFailed("store_failed", "Could not store the source", 502, false);

  const written = await writeStreamAsParts(
    env.store,
    storageKey,
    created.uploadId,
    body,
    partSize,
    totalParts,
  ).catch((err: unknown) => {
    if (err instanceof SourceReadError) {
      noteFailure("ingest_source_read_failed", { storageKey }, err.cause, fromUser);
      return "source_failed" as const;
    }
    noteFailure("ingest_source_write_failed", { storageKey }, err);
    return null;
  });
  if (written === "source_failed") return pullFailed("source_unreachable", "Could not read the source", 502, true);
  if (written === "over_cap") {
    return pullFailed("over_cap", "The source is larger than this ticket allows", 413, true);
  }
  if (written === null) return pullFailed("store_failed", "Could not store the source", 502, false);
  return { ok: true, uploadId: created.uploadId, contentType: storedType, parts: written };
}
