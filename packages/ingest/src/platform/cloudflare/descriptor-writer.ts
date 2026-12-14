// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The video presentation descriptor's conditional write on R2 (inner#2181
 * design 4.3 row 6, CF-04): created with `etagDoesNotMatch: '*'`, replaced
 * with `etagMatches` the etag the presentation state holds.
 */

import type { DescriptorWriter } from "@ingest/platform/types.js";

/**
 * The descriptor writer over an R2 binding.
 * @param bucket - The R2 binding.
 * @returns The writer.
 */
export function cloudflareDescriptorWriter(bucket: R2Bucket): DescriptorWriter {
  return {
    async replace(key: string, body: string, expectedEtag: string | null): Promise<{ etag: string } | null> {
      const written = await bucket.put(key, body, {
        onlyIf: expectedEtag === null ? { etagDoesNotMatch: "*" } : { etagMatches: expectedEtag },
        httpMetadata: { contentType: "application/json" },
      });
      return written === null ? null : { etag: written.etag };
    },
  };
}
