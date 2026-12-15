// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Direct bucket API operations (the deployment's bucket, R2 on Cloudflare) exposed exclusively to the maintenance executor.
 */
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { s3ClientBase, storageConfigFromEnv, type S3CompatibleConfig } from "@core/infra/storage/s3.js";

/**
 * Minimal exact-key physical executor port.
 */
export interface MaintenanceStorage {
  head(key: string): Promise<"missing" | "present">;
  delete(key: string): Promise<void>;
  /** A small stored object's text, or null when it is absent (a canonical key's presentation descriptor, inner#1306 §7.15). */
  read(key: string): Promise<string | null>;
  /** Release the maintenance client at graceful shutdown. */
  close?(): void;
}

/** A direct DELETE can fail definitively or leave its physical outcome unknown. */
export class MaintenanceDeleteError extends Error {
  /**
   * Wrap a storage exception without treating a timeout as a failed deletion.
   * @param uncertain - Whether the remote call may still finish.
   * @param cause - Original SDK failure for application logging.
   */
  constructor(readonly uncertain: boolean, cause: unknown) {
    super("maintenance_delete_failed", {
      cause
    });
    this.name = "MaintenanceDeleteError";
  }
}

/**
 * Build direct signed HEAD/GET/DELETE operations; no CDN or suffix expansion.
 * @param timeoutMs - Deadline for each physical API call.
 * @param config - Explicit compatible endpoint, or the deployment's storage environment.
 * @returns Maintenance-only storage operations.
 * @throws {Error} When a storage setting is absent.
 */
export function createMaintenanceStorage(timeoutMs: number, config:S3CompatibleConfig=storageConfigFromEnv()): MaintenanceStorage {
  const client = new S3Client({ ...s3ClientBase(config), maxAttempts: 1, retryMode: "standard" });
  return {
    close():void {client.destroy();},
    async head(key: string): Promise<"missing" | "present"> {
      try {
        await client.send(new HeadObjectCommand({
          Bucket: config.bucket, Key: key
        }), {
          abortSignal: AbortSignal.timeout(timeoutMs)
        });
        return "present";
      }
      catch (err) {
        if (typeof err === "object" && err !== null && "$metadata" in err && (err.$metadata as {
          httpStatusCode?: number;
        }).httpStatusCode === 404)
          return "missing";
        throw err;
      }
    },
    async read(key: string): Promise<string | null> {
      try {
        const answer = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }), { abortSignal: AbortSignal.timeout(timeoutMs) });
        return answer.Body === undefined ? null : await answer.Body.transformToString();
      }
      catch (err) {
        if (typeof err === "object" && err !== null && "$metadata" in err && (err.$metadata as { httpStatusCode?: number }).httpStatusCode === 404)
          return null;
        throw err;
      }
    },
    async delete(key: string): Promise<void> {
      try {
        await client.send(new DeleteObjectCommand({
          Bucket: config.bucket, Key: key
        }), {
          abortSignal: AbortSignal.timeout(timeoutMs)
        });
      }
      catch (error) {
        const status = typeof error === "object" && error !== null && "$metadata" in error ? (error.$metadata as {
          httpStatusCode?: number;
        }).httpStatusCode : undefined;
        throw new MaintenanceDeleteError(status === undefined || status >= 500, error);
      }
    },
  };
}
