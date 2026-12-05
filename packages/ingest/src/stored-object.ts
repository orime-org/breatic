// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Turning an upload's parts into the object R2 holds (#186, design §6.2).
 *
 * Both steps run in the Worker, so the object never leaves Cloudflare's
 * network to be assembled or read back.
 */

import { SNIFF_WINDOW, canonicalMediaType, sniffMimeTypeOfStream } from "@breatic/shared";

/** A part R2 has accepted, in the form completing the upload needs back. */
export interface RecordedPart {
  partNumber: number;
  etag: string;
}

/**
 * Assemble the object from the parts R2 accepted.
 *
 * An attempt that assembled and then died leaves R2 holding the object while
 * the instance has no record of it, and R2 answers the second assembly the
 * same way it answers one for an upload that was never opened: "the specified
 * multipart upload does not exist". The object being there is what tells those
 * two apart, so a failure asks R2 whether it already did this.
 * @param bucket - The bucket the upload writes to.
 * @param storageKey - The key it writes to.
 * @param uploadId - R2's id for the multipart upload.
 * @param parts - Every part that landed, in any order.
 * @returns What the assembled object weighs.
 * @throws {Error} When R2 refused and no object stands at that key.
 */
export async function assembleObject(
  bucket: R2Bucket,
  storageKey: string,
  uploadId: string,
  parts: RecordedPart[],
): Promise<number> {
  const ordered = [...parts].sort((a, b) => a.partNumber - b.partNumber);
  try {
    const object = await bucket
      .resumeMultipartUpload(storageKey, uploadId)
      .complete(ordered);
    return object.size;
  } catch (err) {
    const stored = await bucket.head(storageKey);
    if (stored === null) throw err;
    return stored.size;
  }
}

/** Why a stream could not be written as parts. */
export type StreamRefusal = "over_cap";

/**
 * The source's body failed while it was being read.
 *
 * Kept apart from a store failure because the two belong to different parties:
 * this one is whoever serves the link, and a part R2 refuses is ours.
 */
export class SourceReadError extends Error {
  /**
   * @param cause - What the source's body failed with.
   */
  constructor(cause: unknown) {
    super("The source's body failed while it was being read", { cause });
    this.name = "SourceReadError";
  }
}

/**
 * Write a stream into an open multipart upload, one part at a time.
 *
 * This is how bytes we fetched ourselves reach R2 (#181, lane ③). A single
 * `put` is not available for them: workerd refuses a stream whose length it
 * does not know ("Provided readable stream must have a known length"), and
 * whether the source declares one is the source's choice, not ours — a chunked
 * or transcoded response declares none. Filling fixed-size parts sidesteps the
 * question, and it is the same write path the browser's upload already uses.
 *
 * `maxParts` is the ceiling the ticket signed. It exists because nothing else
 * bounds this: the browser announces how many parts it will send, while a URL
 * announces nothing, so without it a source that never ends fills the bucket.
 * @param bucket - The bucket the upload writes to.
 * @param storageKey - The key it writes to.
 * @param uploadId - R2's id for the multipart upload.
 * @param body - The bytes to write.
 * @param partSize - How large each part but the last should be.
 * @param maxParts - The most parts this upload may take.
 * @returns The parts R2 accepted, or why the write was refused.
 * @throws {SourceReadError} When the source's body fails while it is being read.
 * @throws {Error} When R2 refuses a part.
 */
export async function writeStreamAsParts(
  bucket: R2Bucket,
  storageKey: string,
  uploadId: string,
  body: ReadableStream<Uint8Array>,
  partSize: number,
  maxParts: number,
): Promise<RecordedPart[] | StreamRefusal> {
  const upload = bucket.resumeMultipartUpload(storageKey, uploadId);
  const reader = body.getReader();
  const parts: RecordedPart[] = [];
  const pending: Uint8Array[] = [];
  let pendingBytes = 0;

  /**
   * Take exactly this many bytes off the front of what is held.
   *
   * A read hands back whatever arrived, which is never the part size, so the
   * boundary falls inside a chunk and the rest of it starts the next part —
   * R2 refuses any part but the last under its floor.
   * @param size - How many bytes to take.
   * @returns Those bytes, contiguous.
   */
  const take = (size: number): Uint8Array => {
    const out = new Uint8Array(size);
    let at = 0;
    while (at < size) {
      const chunk = pending[0]!;
      const room = size - at;
      if (chunk.length <= room) {
        out.set(chunk, at);
        at += chunk.length;
        pending.shift();
      } else {
        out.set(chunk.subarray(0, room), at);
        pending[0] = chunk.subarray(room);
        at = size;
      }
    }
    pendingBytes -= size;
    return out;
  };

  /**
   * Write the next part.
   * @param bytes - What it holds.
   * @returns Nothing.
   */
  const writePart = async (bytes: Uint8Array): Promise<void> => {
    const written = await upload.uploadPart(parts.length + 1, bytes);
    parts.push({ partNumber: parts.length + 1, etag: written.etag });
  };

  try {
    for (;;) {
      const { done, value } = await reader.read().catch((err: unknown) => {
        throw new SourceReadError(err);
      });
      if (done) break;
      pending.push(value);
      pendingBytes += value.length;
      while (pendingBytes >= partSize) {
        if (parts.length >= maxParts) return "over_cap";
        await writePart(take(partSize));
      }
    }
  } finally {
    reader.releaseLock();
  }

  // An empty source still gets one part: R2 will not assemble an upload with
  // none, and a zero-byte object is a truthful answer to what was fetched.
  if (pendingBytes > 0 || parts.length === 0) {
    if (parts.length >= maxParts) return "over_cap";
    await writePart(take(pendingBytes));
  }
  return parts;
}

/** Raised by the byte count when a stream runs past its ceiling. */
class OverCeiling extends Error {
  /** The stream ran past what it may hold. */
  constructor() {
    super("over the ceiling");
    this.name = "OverCeiling";
  }
}

/**
 * Write a stream a container sends back as a new object, under a byte
 * ceiling, and say how large it landed.
 *
 * Shared by what our containers write: a mini-tool's outputs and an upright
 * picture. The ceiling is counted in bytes rather than in parts, so a small
 * ceiling holds exactly.
 * @param bucket - The bucket to write to.
 * @param key - The key to write at.
 * @param body - What the container sent.
 * @param opts - How to store it.
 * @param opts.contentType - What a user will be served.
 * @param opts.customMetadata - What to store beside the bytes.
 * @param opts.partSize - The size of every part but the last.
 * @param opts.maxBytes - The most the object may weigh.
 * @returns The stored size, or `over_cap` when the stream ran past the ceiling.
 * @throws {SourceReadError} When the container's stream fails while it is read.
 * @throws {Error} When R2 refuses a part or the assembly.
 */
export async function writeStreamedObject(
  bucket: R2Bucket,
  key: string,
  body: ReadableStream<Uint8Array>,
  opts: {
    contentType: string;
    customMetadata?: Record<string, string>;
    partSize: number;
    maxBytes: number;
  },
): Promise<{ sizeBytes: number } | StreamRefusal> {
  let seen = 0;
  const counted = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller): void {
        seen += chunk.length;
        if (seen > opts.maxBytes) controller.error(new OverCeiling());
        else controller.enqueue(chunk);
      },
    }),
  );
  const created = await bucket.createMultipartUpload(key, {
    httpMetadata: httpMetadataOf(opts.contentType),
    ...(opts.customMetadata !== undefined && { customMetadata: opts.customMetadata }),
  });
  let parts: RecordedPart[] | StreamRefusal;
  try {
    parts = await writeStreamAsParts(
      bucket,
      key,
      created.uploadId,
      counted,
      opts.partSize,
      Math.ceil(opts.maxBytes / opts.partSize) + 1,
    );
  } catch (err) {
    if (err instanceof SourceReadError && err.cause instanceof OverCeiling) parts = "over_cap";
    else {
      try {
        await created.abort();
      } catch (abortError) {
        throw new AggregateError([err, abortError], "The stream failed and its R2 multipart upload could not be aborted.");
      }
      throw err;
    }
  }
  if (parts === "over_cap") {
    await created.abort();
    return "over_cap";
  }
  try {
    const stored = await created.complete(parts);
    return { sizeBytes: stored.size };
  } catch (completeError) {
    let stored: R2Object | null;
    try {
      stored = await bucket.head(key);
    } catch (headError) {
      try {
        await created.abort();
      } catch (abortError) {
        throw new AggregateError(
          [completeError, headError, abortError],
          "Multipart completion, object inspection, and upload cleanup all failed.",
        );
      }
      throw new AggregateError([completeError, headError], "Multipart completion failed and its object could not be inspected.");
    }
    if (stored !== null) return { sizeBytes: stored.size };
    try {
      await created.abort();
    } catch (abortError) {
      throw new AggregateError([completeError, abortError], "Multipart completion failed and its upload could not be aborted.");
    }
    throw completeError;
  }
}

/**
 * The HTTP metadata an object is written under: its type, and an SVG handed over as a download, since one opened on
 * its own runs its scripts on our asset domain; an `<img>` still draws it (inner#2082). web.dev "Securely hosting user
 * data" names `Content-Disposition: attachment` for content that must not execute, and R2 stores that header but no CSP.
 * @param contentType - The type the object is served as.
 * @returns The metadata.
 */
export function httpMetadataOf(contentType: string): R2HTTPMetadata {
  return contentType === "image/svg+xml" ? { contentType, contentDisposition: "attachment" } : { contentType };
}

/**
 * Write bytes this Worker is holding, and measure what landed.
 *
 * One write rather than a multipart upload: what comes this way is the cover
 * frame the media container cut, which is one small object already in memory.
 *
 * The hash is taken off R2 rather than off the buffer, the same way every
 * other object here is measured — what the ledger keys on has to name what is
 * actually stored.
 * @param bucket - The bucket to write to.
 * @param storageKey - The key to write at.
 * @param bytes - What to store.
 * @param contentType - What a user will be served.
 * @param customMetadata - What to store beside the bytes, for a later read to
 *   take back off the object.
 * @returns The hash and the size of the stored object.
 * @throws {Error} When the write or the read back fails.
 */
export async function storeWholeObject(
  bucket: R2Bucket,
  storageKey: string,
  bytes: Uint8Array,
  contentType: string,
  customMetadata: Record<string, string> = {},
): Promise<{ sha256: string; sizeBytes: number }> {
  const stored = await bucket.put(storageKey, bytes, {
    httpMetadata: httpMetadataOf(contentType),
    customMetadata,
  });
  return {
    sha256: await hashStoredObject(bucket, storageKey),
    sizeBytes: stored.size,
  };
}

/**
 * Hash the object R2 assembled.
 *
 * Streamed rather than buffered: an upload may be gigabytes, and the read
 * stays inside Cloudflare's network where it costs nothing.
 * @param bucket - The bucket holding it.
 * @param storageKey - The assembled object's key.
 * @returns Its SHA-256 as lowercase hex.
 * @throws {Error} When the object is not readable.
 */
export async function hashStoredObject(
  bucket: R2Bucket,
  storageKey: string,
): Promise<string> {
  const stored = await bucket.get(storageKey);
  if (stored === null) throw new Error(`completed object ${storageKey} is missing`);
  const digestStream = new crypto.DigestStream("SHA-256");
  await stored.body.pipeTo(digestStream);
  const digest = await digestStream.digest;
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Read what the stored object says it is.
 *
 * This is the one moment anybody sees these bytes. Every type that reaches
 * storage otherwise is a claim by whoever opened the upload — a browser
 * reading the operating system's guess at an extension, a task type's output
 * decided before a byte moved, a source's own header.
 *
 * Two reads, because the two layers want different things: the signature layer
 * takes the object itself and stops when it knows, while the content-aware
 * layer works off one window of leading bytes. Handing the first one a fixed
 * window instead makes it answer as though that window were the whole file —
 * see `sniffMimeTypeOfStream`, which carries the measurement. The window is
 * the shared one the content-aware layer reads, so the size asked for here and
 * the size looked at there are one figure.
 * @param bucket - The bucket holding it.
 * @param storageKey - The assembled object's key.
 * @returns The media type its bytes are, under the one name the registry lists it by.
 * @throws {Error} When the object is not readable.
 */
export async function sniffStoredObject(
  bucket: R2Bucket,
  storageKey: string,
): Promise<string> {
  const head = await bucket.get(storageKey, {
    range: { offset: 0, length: SNIFF_WINDOW },
  });
  if (head === null) throw new Error(`completed object ${storageKey} is missing`);
  const whole = await bucket.get(storageKey);
  if (whole === null) throw new Error(`completed object ${storageKey} is missing`);
  // One spelling for a format with several, as the ledger records it.
  return canonicalMediaType(
    await sniffMimeTypeOfStream(whole.body, new Uint8Array(await head.arrayBuffer())),
  );
}
