// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The deployment's bucket, reached over its S3-compatible API: which bucket
 * and how is the deployment's cloud's to say (`@core/cloud/`, inner#2181);
 * on Cloudflare it is R2.
 *
 * The configuration carries a pair of addresses that must not be confused: the
 * API endpoint, which answers only to SigV4-signed requests, and the public
 * base, which is what a browser fetches. A URL built on the first is
 * unreadable, and it is the URL that gets pinned onto nodes and into
 * node_history.
 */

import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import { env } from "@core/config/env.js";
import { installedCloud } from "@core/config/schema.js";
import { ObjectMissing, ObjectTooLarge } from "@core/infra/storage/errors.js";
import type { StorageAdapter } from "@core/infra/storage/index.js";

/** Everything needed to reach one S3-compatible bucket. */
export interface S3CompatibleConfig {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /**
   * API endpoint, when the SDK cannot derive it. R2's is account-scoped rather
   * than regional, so leaving this out sends every write to an AWS hostname.
   */
  endpoint?: string;
  /** Where a stored object is read back from. Never the API endpoint. */
  publicBaseUrl: string;
  /**
   * Compute and validate checksums only where an operation requires them, for
   * a store that refuses the SDK's default trailing checksums (inner#2181).
   */
  checksumsWhenRequired?: true;
}

/**
 * Read the deployment's storage configuration out of the environment, as the
 * deployment's cloud reads it (`R2_*` on Cloudflare).
 * @returns The bucket's configuration.
 * @throws {Error} When a required storage variable is missing, or the cloud is not installed.
 */
export function storageConfigFromEnv(): S3CompatibleConfig {
  return installedCloud(env.CLOUD_PROVIDER).storageConfig(env);
}

/**
 * The S3 client settings every caller of one bucket shares: where it is, the
 * keys, and the checksum mode its store accepts.
 * @param config - The bucket's configuration.
 * @returns Settings for `new S3Client`, before the caller's retry policy.
 */
export function s3ClientBase(config: S3CompatibleConfig): S3ClientConfig {
  return {
    region: config.region,
    ...(config.endpoint !== undefined && { endpoint: config.endpoint }),
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    ...(config.checksumsWhenRequired && {
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    }),
  };
}

/** Storage adapter that persists files to an S3-compatible service. */
export class S3StorageAdapter implements StorageAdapter {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly publicBaseUrl: string;

  /**
   * Build the client for one S3-compatible bucket.
   * @param config - Where the bucket is and how to reach it.
   */
  constructor(config: S3CompatibleConfig) {
    this.bucket = config.bucket;
    this.publicBaseUrl = config.publicBaseUrl;

    this.client = new S3Client({
      ...s3ClientBase(config),
      // Pin the retry policy explicitly (#1625 Slice 3) — these are the aws-sdk
      // v3 defaults, made visible instead of implicit. "standard" mode retries
      // transient failures with exponential backoff + full jitter internally.
      maxAttempts: 3,
      retryMode: "standard",
    });
  }

  /**
   * Upload binary data to S3 under `key` and return its public URL.
   * @param key - the S3 object key
   * @param data - the file bytes to upload
   * @param contentType - the MIME type stored as the object's Content-Type
   * @returns the public (CDN or S3-direct) URL of the object
   */
  async upload(key: string, data: Buffer, contentType: string): Promise<string> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
      }),
    );

    return `${this.publicBaseUrl}/${key}`;
  }

  /**
   * Read at most `maxBytes` of an object. Asks for one byte more than that
   * with a Range, so an object holding exactly `maxBytes` is told apart from
   * a larger one without reading the rest of it.
   * @param key - The object's key.
   * @param maxBytes - The most bytes the caller takes.
   * @returns The object's bytes.
   * @throws {ObjectTooLarge} When the object holds more than `maxBytes`.
   * @throws {ObjectMissing} When no object is stored under the key.
   */
  async read(key: string, maxBytes: number): Promise<Uint8Array> {
    let bytes: Uint8Array;
    try {
      const out = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=0-${maxBytes}` }),
      );
      bytes = (await out.Body?.transformToByteArray()) ?? new Uint8Array(0);
    } catch (err) {
      if (err instanceof NoSuchKey) throw new ObjectMissing(key);
      throw err;
    }
    if (bytes.length > maxBytes) throw new ObjectTooLarge(key);
    return bytes;
  }

  /**
   * Build the public URL for an S3 key without fetching.
   * @param key - the S3 object key to build a URL for
   * @returns the public (CDN or S3-direct) URL for the key
   */
  publicUrl(key: string): string {
    return `${this.publicBaseUrl}/${key}`;
  }

  /**
   * The key `url` names, or null when it names nothing of ours.
   *
   * Source authorization and re-hosting share this classification. Equivalent
   * origins and view-only query parameters must resolve to the same object.
   * @param url - The URL to read.
   * @returns The object's key, or null.
   * @throws {never} Invalid addresses do not name a stored object.
   */
  keyFromUrl(url: string): string | null {
    const source = URL.parse(url);
    const base = URL.parse(`${this.publicBaseUrl}/`);
    if (source === null || base === null || source.origin !== base.origin || !source.pathname.startsWith(base.pathname)) return null;
    const key = source.pathname.slice(base.pathname.length);
    return key === "" ? null : key;
  }

}
