// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Hashing a stream with the platform's incremental SHA-256 (inner#2181
 * design 4.2 `Sha256`). The default is workerd's `crypto.DigestStream`; an
 * entry that runs on Node hands in `node:crypto`'s, as the Cloudflare entry
 * hands the step helpers its refusal class.
 */

import type { Sha256 } from "@ingest/platform/types.js";

/**
 * A SHA-256 over workerd's `DigestStream`.
 * @returns The hash.
 */
function digestStreamSha256(): Sha256 {
  const stream = new crypto.DigestStream("SHA-256");
  const writer = stream.getWriter();
  return {
    update: (chunk: Uint8Array): Promise<void> => writer.write(chunk),
    async digest(): Promise<string> {
      await writer.close();
      return [...new Uint8Array(await stream.digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    },
  };
}

/** Makes the hash this platform streams through. */
let makeSha256: () => Sha256 = digestStreamSha256;

/**
 * Hash through another platform's SHA-256.
 * @param factory - Makes one hash.
 * @returns Nothing.
 */
export function useSha256(factory: () => Sha256): void {
  makeSha256 = factory;
}

/**
 * The SHA-256 of a stream, read once as it passes.
 * @param body - The bytes.
 * @returns The digest as lowercase hex.
 * @throws {Error} When the stream fails.
 */
export async function sha256OfStream(body: ReadableStream<Uint8Array>): Promise<string> {
  const hash = makeSha256();
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await hash.update(value);
    }
  } finally {
    reader.releaseLock();
  }
  return hash.digest();
}
