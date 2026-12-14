// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `ObjectStore` contract (inner#2181 design 4.2, 4.3; test spec section 2,
 * rows marked `契约`). One suite, run once per implementation: the Cloudflare
 * one over the R2 binding in workerd (`object-store.cloudflare.test.ts`), and
 * any other platform's over its own store.
 *
 * The interface these cases are written against (`platform/types.ts`):
 *
 * | Method | Shape |
 * |---|---|
 * | `head(key)` | `{ key, size, etag, contentType?, customMetadata, checksums: { sha256?: hex } }` or null |
 * | `get(key, { range? })` | the head fields plus `body` (a byte stream) and `range?: { offset, length }`, or null; `range` is a `Range` header value or the request's headers |
 * | `put(key, bytes \| stream, { contentType?, customMetadata?, sha256? })` | the written object's head |
 * | `putIf(key, bytes, { ifAbsent: true }, options?)` | the written head, or null when the key already holds an object |
 * | `createMultipart(key, options?)` | `{ uploadId }` |
 * | `uploadPart(key, uploadId, partNumber, bytes)` | `{ partNumber, etag }` |
 * | `completeMultipart(key, uploadId, parts, { ifAbsent? })` | the assembled head, or null when `ifAbsent` and the key already holds an object |
 * | `abortMultipart(key, uploadId)` | nothing |
 *
 * Objects are never deleted here; every case writes under a fresh random
 * prefix (the test bucket's lifecycle rule clears it).
 *
 * Every expected value equals what the R2 code does today (`stored-object.ts`,
 * `media-object-route.ts`), with the differences design 4.3 removes on both
 * branches: unquoted etags, and a zero-byte stream written as one whole object.
 */

import { describe, expect, expectTypeOf, it } from "vitest";

import type { ObjectHead, ObjectStore } from "@ingest/platform/types.js";
import { serveOneObject } from "@ingest/media-object-route.js";
import { writeStreamedObject } from "@ingest/stored-object.js";

/** What one implementation's run hands the suite. */
export interface ObjectStoreHarness {
  /** The implementation under test. */
  store: ObjectStore;
  /** Whether a write's supplied SHA-256 is kept by the platform (R2 yes; a store that keeps none, no; design 4.3 row 8). */
  keepsSuppliedSha256: boolean;
}

/** Eight MiB, the browser's part size and the first part of OS-03. */
const MIB8 = 8 * 1024 * 1024;

/**
 * Bytes that differ at every offset, so a misplaced range or part shows.
 * @param size - How many.
 * @param seed - Tells two buffers apart.
 * @returns The bytes.
 */
function patterned(size: number, seed = 0): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + seed * 7 + (i >> 8)) & 0xff;
  return bytes;
}

/**
 * Read a stream to its end.
 * @param body - The stream.
 * @returns Every byte.
 */
async function drain(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(body).arrayBuffer());
}

/**
 * The SHA-256 of some bytes as lowercase hex.
 * @param bytes - The bytes.
 * @returns The digest.
 */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A stream that hands its bytes over in a few chunks.
 * @param bytes - What it carries.
 * @returns The stream.
 */
function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller): void {
      const step = Math.max(1, Math.ceil(bytes.length / 3));
      for (let at = 0; at < bytes.length; at += step) controller.enqueue(bytes.slice(at, at + step));
      controller.close();
    },
  });
}

/**
 * The store wrapped so every call is counted by method name (OS-22, OS-23).
 * @param store - The store.
 * @returns The counting store and its counts.
 */
function counted(store: ObjectStore): { store: ObjectStore; calls: Record<string, number> } {
  const calls: Record<string, number> = {};
  const proxy = new Proxy(store, {
    get(target, name, receiver): unknown {
      const value = Reflect.get(target, name, receiver) as unknown;
      if (typeof value !== "function" || typeof name !== "string") return value;
      return (...args: unknown[]): unknown => {
        calls[name] = (calls[name] ?? 0) + 1;
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { store: proxy, calls };
}

/**
 * Run the contract against one implementation.
 * @param platform - Names the implementation in the case titles.
 * @param make - Builds the harness; called once per case.
 * @returns Nothing; registers the cases.
 */
export function objectStoreContract(platform: string, make: () => Promise<ObjectStoreHarness>): void {
  /**
   * A key under this run's random prefix.
   * @param name - What tells it apart.
   * @returns The key.
   */
  const keyFor = (name: string): string => `h-test-2181/${crypto.randomUUID()}/${name}`;

  describe(`ObjectStore contract on ${platform}`, () => {
    it("OS-01: head and get of a key that holds nothing answer null without throwing", async () => {
      const { store } = await make();
      const key = keyFor("missing.bin");
      await expect(store.head(key)).resolves.toBeNull();
      await expect(store.get(key)).resolves.toBeNull();
    });

    it("OS-02: put reports the byte length as size, and head reads back size and content type", async () => {
      const { store } = await make();
      const key = keyFor("put.png");
      const written = await store.put(key, patterned(1234), { contentType: "image/png" });
      expect(written.size).toBe(1234);
      const head = await store.head(key);
      expect(head?.size).toBe(1234);
      expect(head?.contentType).toBe("image/png");
    });

    it("OS-03: a two-part multipart upload completes with the summed size and the parts' bytes in order", async () => {
      const { store } = await make();
      const key = keyFor("multipart.bin");
      const first = patterned(MIB8, 1);
      const second = patterned(3, 2);
      const { uploadId } = await store.createMultipart(key);
      const p1 = await store.uploadPart(key, uploadId, 1, first);
      const p2 = await store.uploadPart(key, uploadId, 2, second);
      const done = await store.completeMultipart(key, uploadId, [p1, p2]);
      expect(done?.size).toBe(MIB8 + 3);
      const read = await store.get(key);
      const bytes = await drain(read!.body);
      expect(bytes.length).toBe(MIB8 + 3);
      // Compared by digest: deep equality over 8 MiB exhausts workerd's heap.
      expect(await sha256Hex(bytes.subarray(0, MIB8))).toBe(await sha256Hex(first));
      expect(bytes.subarray(MIB8)).toEqual(second);
    });

    it("OS-04: every etag the store hands out is unquoted, and head repeats the one the write returned", async () => {
      const { store } = await make();
      const whole = keyFor("etag-whole.bin");
      const put = await store.put(whole, patterned(1234));
      expect(put.etag).not.toContain('"');
      expect((await store.head(whole))?.etag).toBe(put.etag);

      const multi = keyFor("etag-multi.bin");
      const { uploadId } = await store.createMultipart(multi);
      const p1 = await store.uploadPart(multi, uploadId, 1, patterned(MIB8, 3));
      const p2 = await store.uploadPart(multi, uploadId, 2, patterned(3, 4));
      for (const part of [p1, p2]) expect(part.etag).not.toContain('"');
      const done = await store.completeMultipart(multi, uploadId, [p1, p2]);
      expect(done?.etag).not.toContain('"');
      expect(done?.etag).toMatch(/^[0-9a-fA-F]+-2$/);
      expect((await store.head(multi))?.etag).toBe(done?.etag);
    });

    it("OS-06: lowercase custom metadata reads back exactly as written", async () => {
      const { store } = await make();
      const key = keyFor("meta.png");
      const customMetadata = {
        durationseconds: "4.2",
        coverwidth: "640",
        coverheight: "360",
        sourcetype: "video/mp4",
        width: "1920",
        height: "1080",
      };
      await store.put(key, patterned(16), { contentType: "image/png", customMetadata });
      expect((await store.head(key))?.customMetadata).toEqual(customMetadata);
    });

    it("OS-11: putIf ifAbsent on a free key writes and returns the object", async () => {
      const { store } = await make();
      const key = keyFor("put-if-free.bin");
      const bytes = patterned(40, 5);
      const written = await store.putIf(key, bytes, { ifAbsent: true });
      expect(written).not.toBeNull();
      expect(await drain((await store.get(key))!.body)).toEqual(bytes);
    });

    it("OS-12: putIf ifAbsent on a taken key returns null and leaves the object and its etag alone", async () => {
      const { store } = await make();
      const key = keyFor("put-if-taken.bin");
      const a = patterned(40, 6);
      const first = await store.put(key, a);
      await expect(store.putIf(key, patterned(41, 7), { ifAbsent: true })).resolves.toBeNull();
      const after = await store.get(key);
      expect(await drain(after!.body)).toEqual(a);
      expect(after?.etag).toBe(first.etag);
    });

    it("OS-13: two concurrent putIf ifAbsent on one new key: exactly one wins and its bytes stand", async () => {
      const { store } = await make();
      const key = keyFor("put-if-race.bin");
      const a = patterned(64, 8);
      const b = patterned(64, 9);
      const [ra, rb] = await Promise.all([
        store.putIf(key, a, { ifAbsent: true }),
        store.putIf(key, b, { ifAbsent: true }),
      ]);
      expect([ra, rb].filter((r) => r !== null)).toHaveLength(1);
      const stored = await drain((await store.get(key))!.body);
      expect(stored).toEqual(ra !== null ? a : b);
    });

    it("OS-14: completing a multipart upload ifAbsent over a taken key returns null and keeps the object", async () => {
      const { store } = await make();
      const key = keyFor("multipart-if-taken.bin");
      const a = patterned(100, 10);
      await store.put(key, a);
      const { uploadId } = await store.createMultipart(key);
      const part = await store.uploadPart(key, uploadId, 1, patterned(7, 11));
      await expect(store.completeMultipart(key, uploadId, [part], { ifAbsent: true })).resolves.toBeNull();
      expect((await store.head(key))?.size).toBe(100);
      expect(await drain((await store.get(key))!.body)).toEqual(a);
    });

    it("OS-16: the interface offers no write conditioned on an etag", () => {
      // Enforced by `pnpm typecheck`: the type below fails to compile while
      // ObjectStore carries `ifEtagMatches` anywhere a write could take it.
      expectTypeOf<"ifEtagMatches" extends keyof ObjectStore ? true : false>().toEqualTypeOf<false>();
      expectTypeOf<Parameters<ObjectStore["putIf"]>[2]>().toEqualTypeOf<{ ifAbsent: true }>();
    });

    it("OS-17: a closed range reads those bytes and reports offset and length", async () => {
      const { store } = await make();
      const key = keyFor("ranged.bin");
      const bytes = patterned(12_582_912, 12);
      await store.put(key, bytes);
      const read = await store.get(key, { range: "bytes=100-199" });
      expect(read?.range).toEqual({ offset: 100, length: 100 });
      expect(await drain(read!.body)).toEqual(bytes.subarray(100, 200));
    });

    describe("OS-18, OS-19: the container's object read (serveOneObject) over this store", () => {
      /**
       * Store a 1000-byte object and ask for one range of it.
       * @param range - The Range header.
       * @returns The answer and the stored bytes.
       */
      async function served(range: string): Promise<{ answer: Response; bytes: Uint8Array }> {
        const { store } = await make();
        const key = keyFor("served.bin");
        const bytes = patterned(1000, 13);
        await store.put(key, bytes);
        const request = new Request(`http://r2.local/${key}`, { headers: { range } });
        return { answer: await serveOneObject(request, store, key), bytes };
      }

      it("OS-18: a start on the last byte answers 206 with that byte", async () => {
        const { answer, bytes } = await served("bytes=999-");
        expect(answer.status).toBe(206);
        expect(answer.headers.get("content-range")).toBe("bytes 999-999/1000");
        expect(new Uint8Array(await answer.arrayBuffer())).toEqual(bytes.subarray(999));
      });

      it.each(["bytes=1000-", "bytes=5000-6000"])("OS-19: %s, a start at or past the size, answers 416", async (range) => {
        const { answer } = await served(range);
        expect(answer.status).toBe(416);
        expect(answer.headers.get("content-range")).toBe("bytes */1000");
      });
    });

    it("OS-20: a supplied SHA-256 is kept where the platform keeps one, and absent otherwise without throwing", async () => {
      const harness = await make();
      const key = keyFor("checksummed.bin");
      const bytes = patterned(500, 14);
      const sha256 = await sha256Hex(bytes);
      await harness.store.put(key, bytes, { sha256 });
      const head = (await harness.store.head(key)) as ObjectHead;
      if (harness.keepsSuppliedSha256) expect(head.checksums.sha256).toBe(sha256);
      else expect(head.checksums.sha256).toBeUndefined();
    });

    it("OS-22: a zero-byte stream is written as one whole object, with no multipart upload", async () => {
      const harness = await make();
      const { store, calls } = counted(harness.store);
      const key = keyFor("empty.bin");
      const written = await writeStreamedObject(store, key, streamOf(new Uint8Array(0)), {
        contentType: "application/octet-stream",
        partSize: MIB8,
        maxBytes: MIB8,
      });
      expect(written).toEqual({ sizeBytes: 0 });
      expect(calls["createMultipart"] ?? 0).toBe(0);
      expect((calls["put"] ?? 0) + (calls["putIf"] ?? 0)).toBe(1);
      const read = await harness.store.get(key);
      expect(read?.size).toBe(0);
      expect(await sha256Hex(await drain(read!.body))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    });

    it("OS-23: a one-byte stream still goes through one multipart upload", async () => {
      const harness = await make();
      const { store, calls } = counted(harness.store);
      const key = keyFor("one-byte.bin");
      const written = await writeStreamedObject(store, key, streamOf(new Uint8Array([7])), {
        contentType: "application/octet-stream",
        partSize: MIB8,
        maxBytes: MIB8,
      });
      expect(written).toEqual({ sizeBytes: 1 });
      expect(calls["createMultipart"]).toBe(1);
      expect((await harness.store.head(key))?.size).toBe(1);
    });

    it("OS-24: an aborted multipart upload cannot be completed and leaves no object", async () => {
      const { store } = await make();
      const key = keyFor("aborted.bin");
      const { uploadId } = await store.createMultipart(key);
      const part = await store.uploadPart(key, uploadId, 1, patterned(10, 15));
      await expect(store.abortMultipart(key, uploadId)).resolves.toBeUndefined();
      await expect(store.completeMultipart(key, uploadId, [part])).rejects.toThrow();
      await expect(store.head(key)).resolves.toBeNull();
    });
  });
}
