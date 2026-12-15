// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The video presentation descriptor and the measure on the Cloudflare branch
 * (inner#2181 design 4.3 rows 6 and 8; test spec OS-21, OS-27 to OS-30, CF-04;
 * layer `mf`): the R2 binding in real workerd.
 *
 * CF-04: Cloudflare keeps R2's own conditions, `onlyIf: { etagDoesNotMatch:
 * '*' }` to create the descriptor and `onlyIf: { etagMatches }` to replace
 * it, as `platform/cloudflare/descriptor-writer.ts` writes them. The bucket is
 * wrapped so each case reads the conditions the writer handed R2.
 */

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { cloudflareObjectStore } from "@ingest/platform/cloudflare/object-store.js";
import { cloudflareDescriptorWriter } from "@ingest/platform/cloudflare/descriptor-writer.js";
import { presentationDescriptorContract } from "./contracts/presentation-descriptor-contract.js";

/**
 * The bucket, recording the `onlyIf` of every put.
 * @returns The bucket and the conditions seen.
 */
function recordingBucket(): { bucket: R2Bucket; conditions: unknown[] } {
  const conditions: unknown[] = [];
  const bucket = new Proxy(env.BUCKET, {
    get(target, name, receiver): unknown {
      const value = Reflect.get(target, name, receiver) as unknown;
      if (name !== "put" || typeof value !== "function") return typeof value === "function" ? value.bind(target) : value;
      return (key: string, body: unknown, options?: R2PutOptions): unknown => {
        conditions.push(options?.onlyIf);
        return (value as R2Bucket["put"]).call(target, key, body as string, options);
      };
    },
  });
  return { bucket, conditions };
}

presentationDescriptorContract("Cloudflare (R2)", async () => ({
  store: cloudflareObjectStore(env.BUCKET),
  writer: cloudflareDescriptorWriter(env.BUCKET),
  prefix: "os-descriptor",
}));

describe("CF-04: the Cloudflare descriptor writer keeps R2's conditions", () => {
  it("creates with etagDoesNotMatch '*' and replaces with etagMatches the expected etag", async () => {
    const { bucket, conditions } = recordingBucket();
    const writer = cloudflareDescriptorWriter(bucket);
    const key = `cf04/${crypto.randomUUID()}/source.mp4.presentation.json`;
    const first = await writer.replace(key, '{"v":1}', null);
    await writer.replace(key, '{"v":2}', first!.etag);
    expect(conditions).toEqual([{ etagDoesNotMatch: "*" }, { etagMatches: first!.etag }]);
  });
});
