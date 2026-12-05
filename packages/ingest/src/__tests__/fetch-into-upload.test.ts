// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pulling a provider's URL straight into R2 (#181, lane ③; inner#2072 design 4.6).
 *
 * An AIGC provider answers with a link that expires. Downloading it to our
 * servers and uploading it again would move every byte twice for nothing, so
 * the Worker fetches it where R2 already is, and hashes what landed the same
 * way it hashes bytes a browser sent.
 *
 * The source declares no length we can rely on, which is why the bytes go in
 * as multipart rather than a single put: workerd refuses a stream whose length
 * it does not know, and whether a response declares one is the source's choice.
 *
 * The pull is `pullIntoUpload`, the ft_ instance's `fetch` step, and what it
 * wrote is finished by `finishUpload`, its `finish` step. `/fetch` is gone
 * (4.11); who may start a pull is the ft_ creation route's to check
 * (workflows/__tests__/workflow-routes.test.ts). The statuses the route used
 * to answer ride on each outcome beside its failure code.
 */

import { env } from "cloudflare:test";
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import type { IngestFailureCode, IngestMeasurements, UploadTicketPayload } from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { pullIntoUpload, type PullOutcome } from "@ingest/fetch-into-upload.js";
import { finishUpload, type FinishOutcome } from "@ingest/stored-finish.js";
import { SOURCE_USER_AGENT } from "@ingest/source-request.js";
import type { ProbeReport } from "@ingest/media-metadata.js";
import { head, type Sample } from "./helpers/encoder-heads.js";
import { containerAnswering } from "./helpers/stand-in-container.js";
import { answer, answerWith, assertAllAnswered, stubFetch } from "./helpers/fetch-stub.js";

const PART_SIZE = 5 * 1024 * 1024;
const SOURCE_ORIGIN = "https://provider.test.example";
const SOURCE_PATH = "/results/out.png";

let seq = 0;

beforeAll(() => {
  stubFetch();
});

afterEach(() => {
  assertAllAnswered();
});

/**
 * Bytes no two positions of which are alike, opening as a real file.
 *
 * The parts are cut on fixed boundaries out of reads that arrive in whatever
 * size they arrive in, so the object is assembled from slices this Worker
 * chose. A uniform fill would land byte-for-byte correct however those slices
 * were mixed up; a walking pattern does not.
 *
 * The head is what a reader names the stored object by, and every finish now
 * answers with that name — so bytes that are nothing are refused, whatever the
 * source declared. Which file it opens as is the case's to choose.
 * @param length - How many bytes.
 * @param opens - Which file the first bytes come from.
 * @returns The pattern.
 */
function pattern(length: number, opens: Sample = "png"): Uint8Array {
  const bytes = Uint8Array.from({ length }, (_, i) => (i * 31 + 7) & 0xff);
  bytes.set(head(opens).subarray(0, length), 0);
  return bytes;
}

/**
 * Expect one fetch of the source and answer it with these bytes.
 * @param status - What the provider answers.
 * @param bytes - What it serves.
 */
function expectSource(
  status = 200,
  bytes = pattern(1024),
  headers: Record<string, string> = {},
): void {
  answerWith({ origin: SOURCE_ORIGIN, path: SOURCE_PATH, method: "GET" }, status, bytes, headers);
}

/** How a pull and the finish after it ended. */
type Pulled = FinishOutcome | Extract<PullOutcome, { ok: false }>;

/**
 * Pull a URL into the key a ticket names, then finish what landed, as the ft_
 * instance's `fetch` and `finish` steps do.
 * @param over - Ticket fields to override.
 * @param url - The source to pull.
 * @param run - The cover key, the task deadline and the container to answer.
 * @returns How it ended and the key it was written to.
 */
async function pull(
  over: Partial<UploadTicketPayload> = {},
  url = `${SOURCE_ORIGIN}${SOURCE_PATH}`,
  run?: { coverKey: string; deadlineAt: number; media: Env["MEDIA"] },
): Promise<{ outcome: Pulled; storageKey: string }> {
  const storageKey = `image/2026-09-07/${seq++}_pulled.png`;
  const ticket: UploadTicketPayload = {
    storageKey,
    studioId: "studio-1",
    userId: "user-1",
    totalParts: 4,
    partSize: PART_SIZE,
    contentType: "image/png",
    expiresAt: Date.now() + 300_000,
    deadlineAt: Date.now() + 7_200_000,
    ...over,
  };
  const e = run === undefined ? env : { ...env, MEDIA: run.media };
  const pulled = await pullIntoUpload(e, ticket, url);
  if (!pulled.ok) return { outcome: pulled, storageKey };
  const outcome = await finishUpload(e, {
    storageKey,
    uploadId: pulled.uploadId,
    contentType: pulled.contentType,
    parts: pulled.parts,
    ...(run !== undefined && { coverKey: run.coverKey }),
    deadlineAt: run?.deadlineAt ?? null,
    limits: null,
  });
  return { outcome, storageKey };
}

/**
 * What a pull and its finish measured.
 * @param outcome - How they ended.
 * @returns The measurements.
 * @throws {Error} When either refused.
 */
function measured(outcome: Pulled): IngestMeasurements {
  if (!outcome.ok) throw new Error(`pull refused: ${outcome.code}`);
  return outcome.measurements;
}

/**
 * Which failure an outcome named, the way the route used to name it.
 * @param outcome - How the pull and its finish ended.
 * @returns The failure code, or null for one that succeeded.
 */
function named(outcome: Pulled): IngestFailureCode | null {
  return outcome.ok ? null : outcome.code;
}

describe("pulling a link — the transfer", () => {
  it("names itself to the source, which sites like Wikimedia require before they serve a file", async () => {
    // The answer is only for a request carrying our User-Agent, so a request
    // without one finds nothing to answer it and the pull fails.
    answerWith(
      { origin: SOURCE_ORIGIN, path: SOURCE_PATH, method: "GET", headers: { "user-agent": SOURCE_USER_AGENT } },
      200,
      pattern(1024),
    );

    const { outcome } = await pull();

    expect(outcome.ok).toBe(true);
  });

  it("stores what the source served and measures the object it wrote", async () => {
    const served = pattern(1024);
    expectSource(200, served);

    const { outcome, storageKey } = await pull();

    expect(outcome.ok).toBe(true);
    // What the ledger keys on is computed over the object in R2, not over what
    // anyone said about it — the same rule as an upload the browser sent.
    const answer = measured(outcome);
    expect(answer.sizeBytes).toBe(1024);
    expect(answer.contentType).toBe("image/png");
    expect(answer.sha256).toMatch(/^[0-9a-f]{64}$/);

    const stored = await env.BUCKET.get(storageKey);
    expect(stored).not.toBeNull();
    expect(stored!.size).toBe(1024);
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(served);
    // Set when the upload is opened, so a public read answers with the type
    // the ticket signed rather than application/octet-stream.
    expect(stored!.httpMetadata?.contentType).toBe("image/png");
  });

  // A source that answered 200 and served nothing. Zero bytes are no format at
  // all, and saying so would tell a person their file is a kind we do not take
  // when what happened is that nothing came back — which the ledger already has
  // a settlement for, reached only if this answers.
  it("stores an empty source rather than calling it a format we refuse", async () => {
    expectSource(200, new Uint8Array(0));

    const { outcome } = await pull();

    expect(outcome.ok).toBe(true);
    // The type as well as the size. No bytes read as no format, and answering
    // `application/octet-stream` hands the caller something no lane stores —
    // which it turns into a failure of its own, in place of the settlement the
    // ledger writes for nothing arriving.
    expect(measured(outcome)).toMatchObject({
      sizeBytes: 0,
      contentType: "image/png",
      upright: null,
    });
  });

  it("answers with nothing beyond what it measured", async () => {
    expectSource();

    const { outcome } = await pull();

    // Flat, the way the other endpoints answer, and holding only what this
    // Worker could see. The caller registers the transfer itself.
    expect(
      Object.keys(measured(outcome)).sort(),
    ).toEqual([
      "contentType",
      "cover",
      "durationSeconds",
      "height",
      "sha256",
      "sizeBytes",
      "upright",
      "width",
    ]);
  });

  it("writes a source larger than one part as several", async () => {
    // A read hands back whatever arrived, so the part boundary falls inside a
    // chunk. R2 refuses any part but the last under its 5 MiB floor, which is
    // what a boundary handled wrongly would produce.
    const served = pattern(PART_SIZE + 4096);
    expectSource(200, served);

    const { outcome, storageKey } = await pull();

    expect(outcome.ok).toBe(true);
    const stored = await env.BUCKET.get(storageKey);
    expect(stored!.size).toBe(PART_SIZE + 4096);
    // Every byte, in order: the boundary falls inside one of the reads, and
    // what the second part starts with is the remainder of that read.
    const got = new Uint8Array(await stored!.arrayBuffer());
    expect(got.length).toBe(served.length);
    // `toEqual` on five mebibytes walks the pair element by element through
    // its own equality machinery and costs about five seconds — the whole of
    // what this case spends, and enough to put it past the pool's budget on a
    // CI runner. The assertion is that every byte matches, so name the first
    // that does not: the index says where the part boundary went wrong.
    expect(got.findIndex((byte, i) => byte !== served[i])).toBe(-1);
  });

  it("refuses a source past what the ticket allows", async () => {
    // A URL announces nothing about its size, so this ceiling is all that
    // stands between a source that never ends and a full bucket.
    expectSource(200, pattern(PART_SIZE * 2 + 16));

    const { outcome, storageKey } = await pull({ totalParts: 2 });

    expect(outcome).toMatchObject({ ok: false, code: "over_cap", status: 413 });
    // Nothing was assembled, so nothing stands at the key. What the caller
    // does about the grant and the task row is the caller's, on this answer.
    expect(await env.BUCKET.head(storageKey)).toBeNull();
  });

  it("refuses one that fills the last allowed part exactly", async () => {
    // A source whose length is a whole number of parts leaves nothing over at
    // the end, so the ceiling has to hold while the parts are being written
    // rather than only once the stream runs out.
    expectSource(200, pattern(PART_SIZE * 3));

    const { outcome, storageKey } = await pull({ totalParts: 2 });

    expect(outcome).toMatchObject({ ok: false, code: "over_cap", status: 413 });
    expect(await env.BUCKET.head(storageKey)).toBeNull();
  });

  it("hands back an object it stored even when the task's deadline has come", async () => {
    // The object is written and hashed before the container is asked for a
    // resolution and a poster. A deadline already past costs the upload those
    // two, and a run started anyway would outlive the task.
    const served = pattern(1024);
    expectSource(200, served, { "content-type": "video/mp4" });
    const run = containerAnswering(PULLED_FILM, null);

    const { outcome, storageKey } = await pull(
      { contentType: "application/octet-stream", typeFromSource: true },
      undefined,
      {
        coverKey: `video/2026-09-14/${seq}_spent_cover.png`,
        deadlineAt: Date.now() - 1,
        media: run.media,
      },
    );

    expect(outcome.ok).toBe(true);
    const answer = measured(outcome);
    expect(answer.sizeBytes).toBe(1024);
    expect((await env.BUCKET.head(storageKey))!.size).toBe(1024);
    // The one assertion that holds the window to the call: the deadlines
    // arrived, and the run was still not started.
    expect(run.asked).toBeNull();
  });

  it("answers a source it could not read, storing nothing", async () => {
    expectSource(404, new Uint8Array(0));

    const { outcome, storageKey } = await pull();

    expect(outcome).toMatchObject({ ok: false, code: "source_unreachable", status: 502 });
    expect(await env.BUCKET.head(storageKey)).toBeNull();
  });
});

// The source read has one retry layer, the transport's three sends; the
// Workflow step around it is not retried (workflows/fetch-workflow.ts).
describe("pulling a link — an SVG a model drew", () => {
  // An SVG opened on its own runs its scripts, so it is handed over as a download; an <img> still draws it (inner#2082).
  it("stores it as an attachment, and a picture with none", async () => {
    expectSource(200, new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>'));
    const svg = await pull({ contentType: "image/svg+xml" });
    expect(measured(svg.outcome).contentType).toBe("image/svg+xml");
    const stored = await env.BUCKET.head(svg.storageKey);
    expect(stored!.httpMetadata).toMatchObject({ contentType: "image/svg+xml", contentDisposition: "attachment" });

    expectSource(200, pattern(1024));
    const png = await pull();
    expect((await env.BUCKET.head(png.storageKey))!.httpMetadata?.contentDisposition).toBeUndefined();
  });
});

describe("pulling a link — a source that answers a server error", () => {
  it("asks again and stores what the source served the second time", async () => {
    const served = pattern(1024);
    expectSource(503, new Uint8Array(0));
    expectSource(200, served);

    const { outcome } = await pull();

    expect(measured(outcome).sizeBytes).toBe(served.byteLength);
  });

  it("sends at most three times to a source that keeps failing, then names it unreachable", async () => {
    // A path of its own: the answer persists, so it must not catch another case's request.
    const path = "/results/always-busy.png";
    let sends = 0;
    answer(
      { origin: SOURCE_ORIGIN, path, method: "GET" },
      () => {
        sends += 1;
        return new Response(null, { status: 503 });
      },
      { persist: true },
    );

    const { outcome, storageKey } = await pull({}, `${SOURCE_ORIGIN}${path}`);

    expect(sends).toBe(3);
    expect(outcome).toMatchObject({ ok: false, code: "source_unreachable", status: 502 });
    expect(await env.BUCKET.head(storageKey)).toBeNull();
  });
});

// Four of these answer 502, so a caller reading the status alone would have
// to report every one of them as the source being unreachable — a false
// statement about a third party when our own storage was what broke.
describe("pulling a link — naming which failure this was", () => {
  it("names a source it could not read", async () => {
    expectSource(404, new Uint8Array(0));

    const { outcome } = await pull();

    expect(named(outcome)).toBe("source_unreachable");
  });

  it("names a type it will not store", async () => {
    expectSource(200, pattern(1024), { "content-type": "text/html" });

    const { outcome } = await pull({
      contentType: "application/octet-stream",
      typeFromSource: true,
    });

    expect(named(outcome)).toBe("unsupported_type");
  });

  it("names a source past what the ticket allows", async () => {
    expectSource(200, pattern(PART_SIZE * 2 + 16));

    const { outcome } = await pull({ totalParts: 2 });

    expect(named(outcome)).toBe("over_cap");
  });

  it("names R2 turning the upload down, which is ours rather than the source's", async () => {
    // The one R2 call on this path with no guard of its own answered for the
    // whole endpoint as a bare 500, and a caller reading no name reports the
    // source. Storage refusing to open an upload is store_failed like its
    // sibling that writes the parts.
    expectSource();
    const open = env.BUCKET.createMultipartUpload;
    (env.BUCKET as { createMultipartUpload: unknown }).createMultipartUpload =
      (): Promise<never> => Promise.reject(new Error("r2 is unavailable"));

    try {
      const { outcome } = await pull();
      expect(outcome).toMatchObject({ ok: false, code: "store_failed", status: 502 });
    } finally {
      (env.BUCKET as { createMultipartUpload: unknown }).createMultipartUpload =
        open;
    }
  });

  it("leaves an answer that succeeded unnamed", async () => {
    expectSource();

    const { outcome } = await pull();

    expect(named(outcome)).toBeNull();
  });
});

// Two questions, and only one of them is answered before the bytes move. What
// a source declares decides whether the transfer happens at all and what R2
// freezes on the object; what the ledger records is read off the bytes once
// they are down (#240).
describe("pulling a link — where the stored type comes from", () => {
  it("answers with what the bytes are, not with what anyone declared", async () => {
    expectSource(200, pattern(1024, "mp4"), {
      "content-type": "image/png",
    });

    const { outcome, storageKey } = await pull({ typeFromSource: true });

    expect(outcome.ok).toBe(true);
    const answer = measured(outcome);
    expect(answer.contentType).toBe("video/mp4");
    // R2 takes an object's metadata from the upload it was created under, and
    // the upload was opened before a byte had been seen. The head therefore
    // says what the source announced while the ledger says what the bytes are,
    // and that difference stands: a browser decodes from the bytes, and the
    // ledger is where this object's real type is looked up.
    const stored = await env.BUCKET.head(storageKey);
    expect(stored!.httpMetadata?.contentType).toBe("image/png");
  });

  it("opens the upload under the ticket's type when it asks for no other", async () => {
    // Lane ③ signs a type before a byte moves, from the task type, and the
    // key's extension is decided from the same place. A provider answering
    // with something else does not get to change what the object is served as.
    expectSource(200, pattern(1024), { "content-type": "application/json" });

    const { outcome, storageKey } = await pull();

    expect(outcome.ok).toBe(true);
    const stored = await env.BUCKET.head(storageKey);
    expect(stored!.httpMetadata?.contentType).toBe("image/png");
  });

  it("opens it under the source's type when the ticket asks for it", async () => {
    expectSource(200, pattern(1024, "mp4"), {
      "content-type": "video/mp4",
    });

    const { outcome, storageKey } = await pull({
      contentType: "application/octet-stream",
      typeFromSource: true,
    });

    expect(outcome.ok).toBe(true);
    const stored = await env.BUCKET.head(storageKey);
    expect(stored!.httpMetadata?.contentType).toBe("video/mp4");
  });

  it("reduces the source's type the same way the ticket endpoint does", async () => {
    // A browser honours the LAST parsable value when a header carries commas,
    // so what reaches R2 has to be the first one.
    expectSource(200, pattern(1024, "mp4"), {
      "content-type": "VIDEO/MP4 , text/html",
    });

    const { outcome, storageKey } = await pull({
      contentType: "application/octet-stream",
      typeFromSource: true,
    });

    expect(outcome.ok).toBe(true);
    const stored = await env.BUCKET.head(storageKey);
    expect(stored!.httpMetadata?.contentType).toBe("video/mp4");
  });

  it("refuses a source that is not an uploadable kind, storing nothing", async () => {
    expectSource(200, pattern(1024), { "content-type": "text/html" });

    const { outcome, storageKey } = await pull({
      contentType: "application/octet-stream",
      typeFromSource: true,
    });

    expect(outcome).toMatchObject({ ok: false, code: "unsupported_type", status: 415 });
    expect(await env.BUCKET.head(storageKey)).toBeNull();
  });

  it("refuses a source whose first value is not an uploadable kind", async () => {
    expectSource(200, pattern(1024), {
      "content-type": "text/html,image/png",
    });

    const { outcome, storageKey } = await pull({
      contentType: "application/octet-stream",
      typeFromSource: true,
    });

    expect(outcome).toMatchObject({ ok: false, code: "unsupported_type", status: 415 });
    expect(await env.BUCKET.head(storageKey)).toBeNull();
  });

  it("refuses a source that declares no type at all", async () => {
    expectSource(200, pattern(1024), {});

    const { outcome, storageKey } = await pull({
      contentType: "application/octet-stream",
      typeFromSource: true,
    });

    expect(outcome).toMatchObject({ ok: false, code: "unsupported_type", status: 415 });
    expect(await env.BUCKET.head(storageKey)).toBeNull();
  });
});

/** When the transfer's task runs out, as our worker worked it out. */
const DEADLINE_AT = Date.now() + 7_200_000;

/** A 640x360 film, the shape ffprobe answers with. */
const PULLED_FILM: ProbeReport = {
  durationSeconds: 4,
  streams: [
    {
      index: 0,
      codecType: "video",
      codecName: "h264",
      width: 640,
      height: 360,
      attachedPic: false,
    },
  ],
};

// The caller names a cover key on every call, because it learns the type only
// once the transfer has happened. What it gets for a video has to reach the
// container, and what it gets for anything else has to not.
describe("pulling a link — the cover the caller named", () => {
  it("is asked of the container when the source served a video", async () => {
    expectSource(200, pattern(1024, "mp4"), {
      "content-type": "video/mp4",
    });
    const run = containerAnswering(PULLED_FILM, new Uint8Array([0x89, 0x50, 1, 2]));
    const coverKey = `video/2026-09-14/${seq}_pulled_cover.png`;

    const { outcome, storageKey } = await pull(
      { contentType: "application/octet-stream", typeFromSource: true },
      undefined,
      { coverKey, deadlineAt: DEADLINE_AT, media: run.media },
    );

    expect(outcome.ok).toBe(true);
    expect(run.asked).toMatchObject({ wantCover: true, deadlineAt: DEADLINE_AT });
    expect(run.asked?.objectUrl).toContain(storageKey);
    expect(measured(outcome)).toMatchObject({
      cover: { storageKey: coverKey },
    });
  });

  it("is not asked of it for a source with no frame to lift", async () => {
    expectSource(200, pattern(1024), { "content-type": "image/png" });
    const run = containerAnswering(PULLED_FILM, new Uint8Array([0x89, 0x50, 3, 4]));

    const { outcome } = await pull(
      { contentType: "application/octet-stream", typeFromSource: true },
      undefined,
      {
        coverKey: `image/2026-09-14/${seq}_pulled_cover.png`,
        deadlineAt: DEADLINE_AT,
        media: run.media,
      },
    );

    expect(outcome.ok).toBe(true);
    expect(run.asked).toMatchObject({ wantCover: false });
    expect(measured(outcome)).toMatchObject({
      cover: null,
    });
  });
});
