// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Measuring a stored object (inner#2181 design 4.3 row 8): the platform's own
 * SHA-256 when the write supplied one (R2 keeps it), otherwise the digest of
 * the bytes read back as they stream (some stores keep none, and multipart job
 * outputs carry none), through the platform's incremental SHA-256.
 */

import type { ObjectStore } from "@ingest/platform/types.js";
import { sha256OfStream } from "@ingest/sha256.js";

/** An object's etag, size and the digest of its bytes. */
export interface StoredMeasure {
  etag: string;
  size: number;
  sha256: string;
}

/**
 * Measure a stored object.
 * @param store - The store holding it.
 * @param storageKey - Its key.
 * @returns The etag, size and digest of the bytes measured, or null when the object is missing.
 * @throws {Error} When the store fails.
 */
export async function measureStoredObject(store: ObjectStore, storageKey: string): Promise<StoredMeasure | null> {
  const head = await store.head(storageKey);
  if (head === null) return null;
  if (head.checksums.sha256 !== undefined) return { etag: head.etag, size: head.size, sha256: head.checksums.sha256 };
  const object = await store.get(storageKey);
  if (object === null) return null;
  return { etag: object.etag, size: object.size, sha256: await sha256OfStream(object.body) };
}
