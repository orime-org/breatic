// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How the container writes an output on each platform (inner#2181 design
 * 4.7.3 "容器里的写法"; test spec PW-21 to PW-24, X.1 #1, #14, #22).
 *
 * `put(url, file)` and `putStream(url, body)` in `mini-tool-run.ts` write the
 * way the run body says. A string is today's single address (Cloudflare): one
 * PUT of the whole output. Where writes go in parts, the run body carries a part-write target in
 * its place, `{ parts, partSize }`, where `parts` is
 * `${INGEST_INTERNAL_BASE_URL}/attempts/<token>/objects/<key>`:
 *
 * 1. for part n, `POST ${parts}/parts/<n>` with `{ sizeBytes }` (every part
 *    `partSize` but the last, which states its own size, DD H22) answers
 *    `{ url }`, a presigned UploadPart address;
 * 2. the part's bytes are PUT to that address, which answers its ETag;
 * 3. once the output ends, `POST ${parts}/complete` with
 *    `{ parts: [{ partNumber, etag }] }`.
 *
 * An empty output asks for no part and calls `/complete` with no parts; ingest
 * writes the empty object itself (X.1 #14).
 *
 * A local server stands in for both ingest and the object store and records every request.
 * `partSize` comes from the run body, so these cases use a small one.
 */

import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { put, putStream } from "@ingest/container/mini-tool-run.js";
import { putUpright } from "@ingest/container/upright-probe.js";

/** One request the stand-in received. */
interface Received {
  method: string;
  path: string;
  body: Buffer;
  contentLength: string | undefined;
}

const received: Received[] = [];
/** Part numbers whose part upload answers 500. */
const failingParts = new Set<number>();
let server: Server;
let base: string;
let dir: string;

/** A small part size, as a run body would carry it. */
const P = 1024;

/**
 * Read a request's body.
 * @param req - The request.
 * @returns The bytes.
 */
async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    void bodyOf(req).then((body) => {
      const path = req.url ?? "/";
      received.push({ method: req.method ?? "", path, body, contentLength: req.headers["content-length"] });
      const part = /\/objects\/out\/video\.mp4\/parts\/(\d+)$/.exec(path);
      if (req.method === "POST" && part !== null) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ url: `${base}/store/out/video.mp4?partNumber=${part[1]}&uploadId=u1` }));
        return;
      }
      const upload = /^\/store\/.*partNumber=(\d+)/.exec(path);
      if (req.method === "PUT" && upload !== null) {
        const n = Number(upload[1]);
        if (failingParts.has(n)) {
          res.writeHead(500).end("InternalError");
          return;
        }
        res.writeHead(200, { etag: `"etag-${n}"` }).end();
        return;
      }
      if (req.method === "POST" && path.endsWith("/complete")) {
        res.writeHead(200).end();
        return;
      }
      if (req.method === "PUT" && path.startsWith("/single/")) {
        res.writeHead(200).end();
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  dir = await mkdtemp(join(tmpdir(), "part-write-"));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  received.length = 0;
  failingParts.clear();
});

/**
 * The part-write target the run body carries where writes go in parts.
 * @returns It.
 */
function target(): { parts: string; partSize: number } {
  return { parts: `${base}/attempts/tok/objects/out/video.mp4`, partSize: P };
}

/**
 * Bytes that differ at every offset.
 * @param size - How many.
 * @returns The bytes.
 */
function patterned(size: number): Buffer {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + (i >> 8)) & 0xff;
  return bytes;
}

/**
 * A stream that hands its bytes over in uneven chunks, with no length declared.
 * @param bytes - What it carries.
 * @returns The stream.
 */
function unevenStream(bytes: Buffer): Readable {
  const chunks: Buffer[] = [];
  for (let at = 0, step = 300; at < bytes.length; at += step, step = step === 300 ? 777 : 300) chunks.push(bytes.subarray(at, at + step));
  return Readable.from(chunks);
}

/**
 * The requests of one kind, in order.
 * @param match - What to keep.
 * @returns Them.
 */
function only(match: (r: Received) => boolean): Received[] {
  return received.filter(match);
}

const partAsks = (r: Received): boolean => r.method === "POST" && /\/parts\/\d+$/.test(r.path);
const partPuts = (r: Received): boolean => r.method === "PUT" && r.path.startsWith("/store/");
const completes = (r: Received): boolean => r.method === "POST" && r.path.endsWith("/complete");

describe("writing an output to a single address (Cloudflare)", () => {
  it("PW-21: put with a string address sends the whole file in one PUT, as today (regression: passes today)", async () => {
    const file = join(dir, "single.bin");
    await writeFile(file, patterned(2 * P + 1));
    await put(`${base}/single/out/video.mp4`, file);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ method: "PUT", path: "/single/out/video.mp4", contentLength: String(2 * P + 1) });
    expect(received[0]!.body.length).toBe(2 * P + 1);
  });
});

describe("writing an output in parts", () => {
  it("PW-22: a 2P+1 byte stream of unknown length asks for parts 1, 2, 3 stating P, P, 1, uploads them and completes once with the three ETags", async () => {
    const bytes = patterned(2 * P + 1);
    await putStream(target(), unevenStream(bytes), new AbortController().signal);
    expect(only(partAsks).map((r) => [r.path.split("/").at(-1), JSON.parse(r.body.toString("utf8"))])).toEqual([
      ["1", { sizeBytes: P }],
      ["2", { sizeBytes: P }],
      ["3", { sizeBytes: 1 }],
    ]);
    const puts = only(partPuts);
    expect(puts.map((r) => r.body.length)).toEqual([P, P, 1]);
    expect(Buffer.concat(puts.map((r) => r.body)).equals(bytes)).toBe(true);
    expect(puts.map((r) => r.contentLength)).toEqual([String(P), String(P), "1"]);
    const done = only(completes);
    expect(done).toHaveLength(1);
    expect(JSON.parse(done[0]!.body.toString("utf8"))).toEqual({
      parts: [
        { partNumber: 1, etag: '"etag-1"' },
        { partNumber: 2, etag: '"etag-2"' },
        { partNumber: 3, etag: '"etag-3"' },
      ],
    });
    // Each part is asked for before its bytes go up.
    const order = received.map((r) => (partAsks(r) ? "ask" : partPuts(r) ? "put" : "complete"));
    expect(order).toEqual(["ask", "put", "ask", "put", "ask", "put", "complete"]);
  });

  it("PW-22: put of a 2P+1 byte file to a part-write target writes the same three parts and one complete", async () => {
    const file = join(dir, "parts.bin");
    await writeFile(file, patterned(2 * P + 1));
    await put(target(), file);
    expect(only(partPuts).map((r) => r.body.length)).toEqual([P, P, 1]);
    expect(only(completes)).toHaveLength(1);
  });

  it("PW-23, X.1 #14: an empty output asks for no part and completes once with no parts", async () => {
    await putStream(target(), Readable.from([]), new AbortController().signal);
    expect(only(partAsks)).toHaveLength(0);
    expect(only(partPuts)).toHaveLength(0);
    const done = only(completes);
    expect(done).toHaveLength(1);
    expect(JSON.parse(done[0]!.body.toString("utf8"))).toEqual({ parts: [] });
  });

  it("PW-24: a store 500 on part 2 fails the write and never calls complete", async () => {
    failingParts.add(2);
    await expect(
      putStream(target(), unevenStream(patterned(2 * P + 1)), new AbortController().signal),
    ).rejects.toThrow();
    // The part protocol ran up to the failing part, and stopped there.
    expect(only(partAsks).map((r) => r.path.split("/").at(-1))).toEqual(["1", "2"]);
    expect(only(partPuts)).toHaveLength(2);
    expect(only(completes)).toHaveLength(0);
  });
});

describe("writing an upright copy (inner#2181 design 4.7.3: a gateway that takes no body over 32 MB)", () => {
  it("to a part-write target: a copy larger than one part goes up in parts, each ask stating the pixel size, and completes once", async () => {
    const bytes = patterned(P + 10);
    const status = await putUpright(target(), { "x-upright-width": "3000", "x-upright-height": "4000" }, bytes);
    expect(status).toBe(200);
    expect(only(partAsks).map((r) => JSON.parse(r.body.toString("utf8")))).toEqual([
      { sizeBytes: P, metadata: { width: "3000", height: "4000" } },
      { sizeBytes: 10, metadata: { width: "3000", height: "4000" } },
    ]);
    expect(Buffer.concat(only(partPuts).map((r) => r.body)).equals(bytes)).toBe(true);
    expect(only(completes)).toHaveLength(1);
  });

  it("to a single address (Cloudflare): one PUT of the whole copy, the pixel size in its headers, as today", async () => {
    const status = await putUpright(`${base}/single/out/video.mp4`, { "x-upright-width": "3000" }, patterned(P + 10));
    expect(status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ method: "PUT", path: "/single/out/video.mp4", contentLength: String(P + 10) });
  });
});
