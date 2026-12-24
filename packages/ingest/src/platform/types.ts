// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the ingest code needs from the cloud it runs on (inner#2181 design
 * 4.2). Code shared by every platform reaches storage, the completion
 * outbox, background tasks and error reporting only through these; Cloudflare's
 * implementations live in `platform/cloudflare/`. Each interface carries only
 * what every cloud does.
 */

import type { LeasedCompletion } from "@shared/upload/completion.js";

import type { Env } from "@ingest/index.js";

/** What a stored object says about itself. */
export interface ObjectHead {
  key: string;
  size: number;
  /** Unquoted on every cloud (design 4.3 row 3). */
  etag: string;
  contentType?: string;
  /** Keys are lowercase in everything we write (design 4.3 row 4). */
  customMetadata: Record<string, string>;
  /** The SHA-256 the platform kept for a write that supplied one, as lowercase hex; a store that keeps none leaves it out. */
  checksums: { sha256?: string };
}

/** A stored object read back, whole or one range of it. */
export interface StoredObject extends ObjectHead {
  body: ReadableStream<Uint8Array>;
  /** The bytes served when a range was asked for and could be resolved. */
  range?: { offset: number; length: number };
}

/** A read's byte range: a `Range` header value, a request's headers, or an explicit window. */
export type ObjectRange = string | Headers | { offset: number; length: number };

/** What a write stores beside the bytes. */
export interface ObjectWriteOptions {
  contentType?: string;
  customMetadata?: Record<string, string>;
  /** Lowercase hex the platform checks and keeps where it can (R2). */
  sha256?: string;
}

/** A part a multipart upload accepted. */
export interface UploadedPart {
  partNumber: number;
  etag: string;
}

/**
 * The object store (R2 on Cloudflare). Objects are never
 * deleted or listed here. There is no write conditioned on an etag: the one
 * place that replaces under a condition, the video presentation descriptor,
 * has a writer of its own per platform (design 4.3 row 6).
 */
export interface ObjectStore {
  /** The object's head, or null when the key holds nothing. */
  head(key: string): Promise<ObjectHead | null>;
  /** The object, or the asked range of it, or null when the key holds nothing. */
  get(key: string, options?: { range?: ObjectRange }): Promise<StoredObject | null>;
  /** Write a whole object; a stream must have a known length. */
  put(key: string, value: Uint8Array | ReadableStream<Uint8Array> | string, options?: ObjectWriteOptions): Promise<ObjectHead>;
  /** Write only when the key holds nothing; null when it already holds an object. */
  putIf(key: string, value: Uint8Array | string, condition: { ifAbsent: true }, options?: ObjectWriteOptions): Promise<ObjectHead | null>;
  createMultipart(key: string, options?: Pick<ObjectWriteOptions, "contentType" | "customMetadata">): Promise<{ uploadId: string }>;
  uploadPart(key: string, uploadId: string, partNumber: number, bytes: Uint8Array): Promise<UploadedPart>;
  /** Assemble the parts; with `ifAbsent`, null when the key already holds an object. */
  completeMultipart(key: string, uploadId: string, parts: readonly UploadedPart[], options?: { ifAbsent?: boolean }): Promise<ObjectHead | null>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
}

/**
 * An incremental SHA-256 (design 4.2): workerd's `crypto.DigestStream` on
 * Cloudflare, `node:crypto`'s `createHash` on Node, so an object of any size
 * is hashed as it streams past and never held whole.
 */
export interface Sha256 {
  /** Feed the next bytes. */
  update(chunk: Uint8Array): Promise<void>;
  /** The digest of everything fed, as lowercase hex. */
  digest(): Promise<string>;
}

/** What a pull asks for. */
export interface OutboxLease {
  batchSize: number;
  visibilityTimeoutMs: number;
  waitMs: number;
}

/** Leases acknowledged, and leases put back after a delay. */
export interface OutboxAcks {
  acks: readonly { lease_id: string }[];
  retries: readonly { lease_id: string; delay_ms: number }[];
}

/**
 * The completion outboxes (inner#2072 design 4.1), each addressed by name:
 * the shared outbox and one inbox per server process.
 */
export interface Outbox {
  /** Store a message unless one stands under the same key; without a retention it stays until acknowledged. */
  append(outbox: string, dedupeKey: string, body: unknown, retentionMs?: number): Promise<void>;
  /** Lease up to a batch, holding an empty pull up to its wait. */
  pull(outbox: string, lease: OutboxLease): Promise<LeasedCompletion[]>;
  /** Settle leases; answers how many were not current. */
  ack(outbox: string, request: OutboxAcks): Promise<number>;
}

/** The background task kinds: finishing an upload, pulling a link, reading a waveform, reading media again. */
export type BackgroundTaskKind = "up" | "ft" | "pk" | "md";

/** A background task as its status read answers. */
export interface BackgroundTaskStatus {
  status: string;
  output?: unknown;
}

/** Background tasks under ids computed from their work (Workflows on Cloudflare). */
export interface BackgroundTasks {
  /** Create a task; an id that already exists counts as created. */
  create(id: string, kind: BackgroundTaskKind, params: unknown): Promise<void>;
  /** The task's status, or null when there is none (`GET /workflows/{id}` answers 404). */
  status(id: string): Promise<BackgroundTaskStatus | null>;
  /** End a task; one that already ended or never existed counts as ended. */
  terminate(id: string): Promise<void>;
}

/**
 * Replaces the video presentation descriptor only while it is the one the
 * presentation state last wrote, inside that key's exclusive section (design
 * 4.3 row 6). Cloudflare keeps R2's own conditions; a store without them
 * heads and compares under a lock before an ordinary put.
 */
export interface DescriptorWriter {
  /**
   * Write the descriptor when the stored one has `expectedEtag` (null: when there is none).
   * @returns The written object's etag, or null when the stored descriptor is not the one expected.
   */
  replace(key: string, body: string, expectedEtag: string | null): Promise<{ etag: string } | null>;
}

/** What a reported failure carries besides its error or message. */
export interface FailureHint {
  tags: { label: string };
  contexts: { ingest: Record<string, unknown> };
}

/**
 * Where `noteFailure` reports what it logs (`error-monitoring.ts`): the error
 * monitoring SDK of the runtime, `@sentry/cloudflare` on Cloudflare and
 * `@sentry/node` on Node, both of which take these two calls as they are.
 */
export interface FailureReporter {
  captureMessage(message: string, context: FailureHint & { level: "error"; fingerprint?: string[] }): unknown;
  captureException(err: unknown, hint: FailureHint): unknown;
}

/**
 * What the code every platform shares reads its platform through, beside the
 * settings and bindings in `env`: the object store, and on Node the undici
 * dispatcher a link is pulled through, handed to `fetch` in the request init
 * (one that connects only to checked public addresses, design 4.6, the
 * outbound pull); Cloudflare's Worker `fetch` reaches only the public
 * internet and needs none.
 */
export type PlatformEnv = Env & {
  store: ObjectStore;
  sourceDispatcher?: object;
};

/**
 * State the platform could not take hold of in time because another request held it; the front answers 503 and the
 * caller sends again (design 4.9). Cloudflare never throws it.
 */
export class PlatformBusyError extends Error {}
