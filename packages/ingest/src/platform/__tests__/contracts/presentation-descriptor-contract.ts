// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The video presentation descriptor's conditional replacement and the
 * stored-object measure, on each branch (inner#2181 design 4.3 rows 6 and 8;
 * test spec OS-21, OS-27 to OS-30).
 *
 * The descriptor is replaced only while it is the object the presentation
 * state last wrote (`state.descriptorETag`), and created only when absent
 * (the publish step of `video-presentation-store.ts`). `ObjectStore` has no
 * `ifEtagMatches` (design 4.3 row 6), so each branch provides a
 * `DescriptorWriter` with one method, `replace(key, body, expectedEtag)`,
 * called inside the presentation's serial gate: it answers the written
 * object's `{ etag }`, or null when the stored descriptor is not the one
 * expected (`expectedEtag` null: any descriptor at all). Cloudflare's keeps
 * R2's `onlyIf` (`etagMatches`, `etagDoesNotMatch: '*'`); a store without
 * conditional writes may head the key and compare before an ordinary put
 * inside its row lock, which gives the same result. On null the shared code leaves the
 * selection where it was.
 *
 * The measure is the shared `measureStoredObject(store, key)` in
 * `stored-measure.ts`, which `measureOutside` calls: the platform's SHA-256
 * when the head carries one (R2), otherwise the digest of the bytes read back
 * (a store that keeps none).
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { ObjectStore } from "@ingest/platform/types.js";
import { measureStoredObject } from "@ingest/stored-measure.js";

/** One branch's descriptor writer. */
export interface DescriptorWriter {
  replace(key: string, body: string, expectedEtag: string | null): Promise<{ etag: string } | null>;
}

/** What one branch's run hands the suite. */
export interface DescriptorHarness {
  /** The store the descriptor lives in, for arranging and reading back. */
  store: ObjectStore;
  /** The branch's writer over that store. */
  writer: DescriptorWriter;
  /** The prefix every key goes under. */
  prefix: string;
}

/**
 * Read an object's bytes back as text.
 * @param store - The store.
 * @param key - The key.
 * @returns The text, or null when the key holds nothing.
 */
async function textOf(store: ObjectStore, key: string): Promise<string | null> {
  const object = await store.get(key);
  return object === null ? null : new Response(object.body).text();
}

/**
 * Run the contract against one branch.
 * @param platform - Names the branch in the case titles.
 * @param make - Builds the harness; called once per case.
 * @returns Nothing; registers the cases.
 */
export function presentationDescriptorContract(platform: string, make: () => Promise<DescriptorHarness>): void {
  describe(`video presentation descriptor on ${platform}`, () => {
    /**
     * A descriptor key no other case uses.
     * @param h - The harness.
     * @returns The key.
     */
    const freshKey = (h: DescriptorHarness): string => `${h.prefix}/${crypto.randomUUID()}/source.mp4.presentation.json`;

    it("OS-27: with no descriptor and nothing expected, it is written and its etag answered", async () => {
      const h = await make();
      const key = freshKey(h);
      const written = await h.writer.replace(key, '{"v":1}', null);
      expect(written).not.toBeNull();
      expect((await h.store.head(key))?.etag).toBe(written!.etag);
      expect(await textOf(h.store, key)).toBe('{"v":1}');
    });

    it("OS-28: the descriptor the state expects is replaced, under a new etag", async () => {
      const h = await make();
      const key = freshKey(h);
      const first = await h.writer.replace(key, '{"v":1}', null);
      const second = await h.writer.replace(key, '{"v":2}', first!.etag);
      expect(second).not.toBeNull();
      expect(second!.etag).not.toBe(first!.etag);
      expect((await h.store.head(key))?.etag).toBe(second!.etag);
      expect(await textOf(h.store, key)).toBe('{"v":2}');
    });

    it("OS-29: a descriptor other than the one the state expects is left as it is", async () => {
      const h = await make();
      const key = freshKey(h);
      const first = await h.writer.replace(key, '{"v":1}', null);
      const newer = await h.writer.replace(key, '{"v":2}', first!.etag);
      expect(await h.writer.replace(key, '{"v":3}', first!.etag)).toBeNull();
      expect((await h.store.head(key))?.etag).toBe(newer!.etag);
      expect(await textOf(h.store, key)).toBe('{"v":2}');
    });

    it("OS-30: with nothing expected, a descriptor already there is left as it is", async () => {
      const h = await make();
      const key = freshKey(h);
      const first = await h.writer.replace(key, '{"v":1}', null);
      expect(await h.writer.replace(key, '{"v":9}', null)).toBeNull();
      expect((await h.store.head(key))?.etag).toBe(first!.etag);
      expect(await textOf(h.store, key)).toBe('{"v":1}');
    });

    it("OS-21: the measure answers the SHA-256 of the bytes written, whether or not the platform kept one", async () => {
      const h = await make();
      const key = `${h.prefix}/${crypto.randomUUID()}/playback.mp4`;
      const bytes = new Uint8Array(4096).map((_, i) => (i * 7) & 0xff);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      await h.store.put(key, bytes, { contentType: "video/mp4", sha256 });
      const measured = await measureStoredObject(h.store, key);
      expect(measured).toEqual({ etag: (await h.store.head(key))!.etag, size: 4096, sha256 });
      expect(await measureStoredObject(h.store, `${key}.missing`)).toBeNull();
    });
  });
}
