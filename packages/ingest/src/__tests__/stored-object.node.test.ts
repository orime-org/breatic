// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi } from "vitest";

import { SourceReadError, writeStreamedObject } from "@ingest/stored-object.js";
import { cloudflareObjectStore } from "@ingest/platform/cloudflare/object-store.js";

describe("writeStreamedObject", () => {
  // inner#2181 design 4.3 row 9: the first chunk is read before an upload is
  // opened, so a stream that fails before its first byte opens none.
  it("opens no multipart upload when the input stream fails before its first byte", async () => {
    const abort = vi.fn(async () => undefined);
    const bucket = {
      createMultipartUpload: vi.fn(async () => ({ uploadId: "upload-1", abort })),
      resumeMultipartUpload: vi.fn(() => ({ uploadPart: vi.fn(async () => ({ etag: "part-1" })) })),
    } as unknown as R2Bucket;
    const body = new ReadableStream<Uint8Array>({
      start(controller): void {
        controller.error(new Error("container stream ended"));
      },
    });

    await expect(writeStreamedObject(cloudflareObjectStore(bucket), "segment.mp4", body, {
      contentType: "video/mp4",
      partSize: 5,
      maxBytes: 10,
    })).rejects.toBeInstanceOf(SourceReadError);

    expect(bucket.createMultipartUpload).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
  });

  it("aborts the multipart upload when completion fails before an object exists", async () => {
    const abort = vi.fn(async () => undefined);
    const bucket = {
      createMultipartUpload: vi.fn(async () => ({
        uploadId: "upload-1",
        abort,
        complete: vi.fn(async () => { throw new Error("completion failed"); }),
      })),
      resumeMultipartUpload: vi.fn(() => ({
        uploadPart: vi.fn(async () => ({ etag: "part-1" })),
      })),
      head: vi.fn(async () => null),
    } as unknown as R2Bucket;
    const body = new ReadableStream<Uint8Array>({
      start(controller): void {
        controller.enqueue(new Uint8Array([1]));
        controller.close();
      },
    });

    await expect(writeStreamedObject(cloudflareObjectStore(bucket), "segment.mp4", body, {
      contentType: "video/mp4",
      partSize: 5,
      maxBytes: 10,
    })).rejects.toThrow("completion failed");

    expect(abort).toHaveBeenCalledOnce();
  });
});
