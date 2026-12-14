// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `ObjectStore` over an R2 binding (inner#2181 design 4.2, 4.3). It makes
 * the same R2 calls the stored-object code made before the platform layer:
 * parts go through `resumeMultipartUpload`, and an upload this store opened
 * is completed and aborted on the handle `createMultipartUpload` returned.
 */

import type { ObjectHead, ObjectRange, ObjectStore, ObjectWriteOptions, StoredObject, UploadedPart } from "@ingest/platform/types.js";

/**
 * Lowercase hex of a digest.
 * @param digest - The digest bytes.
 * @returns The hex.
 */
function hex(digest: ArrayBuffer): string {
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * An R2 object's head in the store's shape.
 * @param object - What R2 answered.
 * @returns The head.
 */
function headOf(object: R2Object): ObjectHead {
  const sha256 = object.checksums?.sha256;
  const contentType = object.httpMetadata?.contentType;
  return {
    key: object.key,
    size: object.size,
    etag: object.etag,
    ...(contentType !== undefined && { contentType }),
    customMetadata: object.customMetadata ?? {},
    checksums: sha256 === undefined ? {} : { sha256: hex(sha256) },
  };
}

/**
 * The range option R2 takes for a store range.
 * @param range - The store range.
 * @returns R2's range: headers it parses itself, or the window.
 */
function r2Range(range: ObjectRange): Headers | R2Range {
  return typeof range === "string" ? new Headers({ range }) : range;
}

/**
 * R2's put options for a store write.
 * @param options - The store options.
 * @returns R2's options.
 */
function r2PutOptions(options: ObjectWriteOptions = {}): R2PutOptions {
  return {
    ...(options.contentType !== undefined && { httpMetadata: { contentType: options.contentType } }),
    ...(options.customMetadata !== undefined && { customMetadata: options.customMetadata }),
    ...(options.sha256 !== undefined && { sha256: options.sha256 }),
  };
}

/**
 * Wrap an R2 binding as an `ObjectStore`.
 * @param bucket - The R2 binding.
 * @returns The store.
 */
export function cloudflareObjectStore(bucket: R2Bucket): ObjectStore {
  /** Uploads this store opened, completed and aborted on their own handle. */
  const created = new Map<string, R2MultipartUpload>();

  /**
   * The handle that completes or aborts an upload.
   * @param key - Its key.
   * @param uploadId - R2's id for it.
   * @returns The handle.
   */
  const settling = (key: string, uploadId: string): R2MultipartUpload =>
    created.get(uploadId) ?? bucket.resumeMultipartUpload(key, uploadId);

  return {
    async head(key: string): Promise<ObjectHead | null> {
      const object = await bucket.head(key);
      return object === null ? null : headOf(object);
    },

    async get(key: string, options?: { range?: ObjectRange }): Promise<StoredObject | null> {
      const object = await bucket.get(key, options?.range === undefined ? undefined : { range: r2Range(options.range) });
      if (object === null || !("body" in object)) return null;
      const served = object.range as { offset?: number; length?: number } | undefined;
      return {
        ...headOf(object),
        body: object.body,
        ...(served?.offset !== undefined && served.length !== undefined && { range: { offset: served.offset, length: served.length } }),
      };
    },

    async put(key: string, value: Uint8Array | ReadableStream<Uint8Array> | string, options?: ObjectWriteOptions): Promise<ObjectHead> {
      return headOf(await bucket.put(key, value, r2PutOptions(options)));
    },

    async putIf(key: string, value: Uint8Array | string, _condition: { ifAbsent: true }, options?: ObjectWriteOptions): Promise<ObjectHead | null> {
      const written = await bucket.put(key, value, { ...r2PutOptions(options), onlyIf: { etagDoesNotMatch: "*" } });
      return written === null ? null : headOf(written);
    },

    async createMultipart(key: string, options?: Pick<ObjectWriteOptions, "contentType" | "customMetadata">): Promise<{ uploadId: string }> {
      const upload = await bucket.createMultipartUpload(key, r2PutOptions(options));
      created.set(upload.uploadId, upload);
      return { uploadId: upload.uploadId };
    },

    async uploadPart(key: string, uploadId: string, partNumber: number, bytes: Uint8Array): Promise<UploadedPart> {
      const part = await bucket.resumeMultipartUpload(key, uploadId).uploadPart(partNumber, bytes);
      return { partNumber, etag: part.etag };
    },

    async completeMultipart(
      key: string,
      uploadId: string,
      parts: readonly UploadedPart[],
      options?: { ifAbsent?: boolean },
    ): Promise<ObjectHead | null> {
      const upload = settling(key, uploadId);
      // R2 has no condition on completing an upload; nothing on this branch
      // completes one over a key it may share, so a head first suffices.
      if (options?.ifAbsent === true && (await bucket.head(key)) !== null) {
        await upload.abort();
        created.delete(uploadId);
        return null;
      }
      const object = await upload.complete([...parts]);
      created.delete(uploadId);
      return headOf(object);
    },

    async abortMultipart(key: string, uploadId: string): Promise<void> {
      await settling(key, uploadId).abort();
    },
  };
}
