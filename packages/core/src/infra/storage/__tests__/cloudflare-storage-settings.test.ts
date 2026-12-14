// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Object storage on the public build stays what it is on main (inner#2181,
 * design 4.15.1 core row): settings from `R2_*` and `UPLOAD_BASE_URL`, region
 * `auto`, no checksum mode, the same missing-setting refusal, the same retry
 * policies and public URL.
 *
 * The SDK client is replaced by a recorder so what each caller hands
 * `S3Client` can be read back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ clientConfigs: [] as Record<string, unknown>[] }));

vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  class RecordingS3Client {
    constructor(config: Record<string, unknown>) {
      sdk.clientConfigs.push(config);
    }

    async send(): Promise<Record<string, unknown>> {
      return {};
    }

    destroy(): void {}
  }
  return { ...real, S3Client: RecordingS3Client };
});

const { initCore } = await import("@core/config/runtime.js");
const { storageConfigFromEnv, S3StorageAdapter } = await import("@core/infra/storage/s3.js");
const { createMaintenanceStorage } = await import("@core/maintenance/storage.js");

/** The five R2 settings, in the order the refusal names them. */
const R2_SETTINGS = {
  R2_BUCKET: "b",
  R2_ACCESS_KEY: "k",
  R2_SECRET_KEY: "s",
  R2_S3_ENDPOINT: "https://acc.r2.example",
  UPLOAD_BASE_URL: "https://cdn.example",
} as const;

/**
 * Start core as a Cloudflare deployment with the given storage settings.
 * @param over - Settings to override on the PS-07 values.
 */
function startCloudflare(over: Record<string, string> = {}): void {
  initCore({
    DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic",
    YJS_DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic_yjs",
    CLOUD_PROVIDER: "cloudflare",
    ...R2_SETTINGS,
    ...over,
  });
}

beforeEach(() => {
  sdk.clientConfigs.length = 0;
});

afterEach(() => {
  initCore(process.env);
});

describe("cloudflare object storage settings", () => {
  it("PS-07 cloudflare storage settings come from R2_* and UPLOAD_BASE_URL", () => {
    startCloudflare();

    const config = storageConfigFromEnv();

    expect(config).toEqual({
      bucket: "b",
      region: "auto",
      accessKeyId: "k",
      secretAccessKey: "s",
      endpoint: "https://acc.r2.example",
      publicBaseUrl: "https://cdn.example",
    });
    expect(Object.hasOwn(config, "checksumsWhenRequired")).toBe(false);
  });

  it.each(Object.keys(R2_SETTINGS))("PS-08 an empty %s is refused by name", (name) => {
    startCloudflare({ [name]: "" });

    expect(() => storageConfigFromEnv()).toThrow(new Error(`R2 storage requires ${name}`));
  });

  it("PS-08 every R2 setting empty is refused naming all five in order", () => {
    startCloudflare(Object.fromEntries(Object.keys(R2_SETTINGS).map((name) => [name, ""])));

    expect(() => storageConfigFromEnv()).toThrow(Error);
    expect(() => storageConfigFromEnv()).toThrow(
      new Error("R2 storage requires R2_BUCKET, R2_ACCESS_KEY, R2_SECRET_KEY, R2_S3_ENDPOINT, UPLOAD_BASE_URL"),
    );
  });

  it("PS-09 the adapter and the maintenance client use no checksum mode and keep their retry policies and public URL", async () => {
    startCloudflare();
    const config = storageConfigFromEnv();

    const adapter = new S3StorageAdapter(config);
    createMaintenanceStorage(1000, config);

    expect(sdk.clientConfigs).toHaveLength(2);
    const [adapterClient, maintenanceClient] = sdk.clientConfigs as [Record<string, unknown>, Record<string, unknown>];
    for (const client of [adapterClient, maintenanceClient]) {
      expect(Object.hasOwn(client, "requestChecksumCalculation")).toBe(false);
      expect(Object.hasOwn(client, "responseChecksumValidation")).toBe(false);
    }
    expect(adapterClient.maxAttempts).toBe(3);
    expect(adapterClient.retryMode).toBe("standard");
    expect(maintenanceClient.maxAttempts).toBe(1);

    await expect(adapter.upload("a/b.png", Buffer.from("png"), "image/png")).resolves.toBe(
      "https://cdn.example/a/b.png",
    );
  });
});
