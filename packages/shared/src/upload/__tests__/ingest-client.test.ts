// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Sending bytes to the ingest Worker (#173 design §4.2, #181 lane ②, #206
 * design §3.5).
 *
 * Two steps here, taken by different hands (inner#1595): our server opens the
 * upload with the ticket and the shared secret (`openUploadAtIngest`), and
 * whoever holds the bytes PUTs each part from the token that open answered
 * with (`sendBytesToIngest`), never holding the ticket. Since the token
 * rotates per part, what has to be shown is that part n carries the token part
 * n-1 handed back.
 *
 * What the Worker measured over a stored object is read through one schema
 * (`ingestMeasurements`), whichever message carries it.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { httpRequest } from '@shared/http/request.js';
import { decideRetry } from '@shared/http/decide-retry.js';
import { MAX_TIMER_MS } from '@shared/http/constants.js';
import { DeadlinePassed } from '@shared/http/deadline.js';
import { INGEST_FAILURE_HEADER } from '@shared/upload/ingest-failure.js';
import {
  sendBytesToIngest,
  openUploadAtIngest,
  readStoredMediaAtIngest,
  ingestMeasurements,
  UploadHttpError,
  type UploadClientConfig,
} from '@shared/upload/ingest-client.js';
import * as sharedEntry from '@shared/index.js';
import type { OpenedIngestTarget } from '@shared/index.js';

vi.mock('@shared/http/request.js', () => ({ httpRequest: vi.fn() }));

const mockedRequest = vi.mocked(httpRequest);

const PART_SIZE = 5 * 1024 * 1024;
const SECRET = 'shared-secret';
const WORKER_URL = 'https://ingest.example.com';

const cfg: UploadClientConfig = {
  maxUploadBytes: 2 * 1024 * 1024 * 1024,
  clientMaxAttempts: 3,
  clientRetryBaseDelayMs: 500,
  uploadIdleTimeoutMs: 60_000,
};

/**
 * An upload our server already opened (inner#1595 test spec 0.4): the layout
 * and the first token, and no ticket.
 */
function opened(over: Partial<OpenedIngestTarget> = {}): OpenedIngestTarget {
  return {
    uploadUrl: WORKER_URL,
    uploadId: 'upload-1',
    token: 'token-1',
    partSize: PART_SIZE,
    totalParts: 1,
    ...over,
  };
}

/** A file of `bytes` bytes. */
function fileOf(bytes: number): File {
  return new File([new Uint8Array(bytes)], 'shot.png', { type: 'image/png' });
}

/** An answer with `body` as its JSON, and the failure it named if any. */
function answers(status: number, body: unknown, failure?: string): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    headers: {
      get: (name: string) =>
        name === INGEST_FAILURE_HEADER ? (failure ?? null) : null,
    },
  } as unknown as Response;
}

/** The url of the nth call. */
function urlOf(nth: number): string {
  return String(mockedRequest.mock.calls[nth]?.[0]);
}

/** The headers of the nth call. */
function headersOf(nth: number): Record<string, string> {
  const init = mockedRequest.mock.calls[nth]?.[1];
  return (init?.headers ?? {}) as Record<string, string>;
}

/** The transport options of the nth call. */
function optionsOf(nth: number): {
  replaySafe: boolean;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
} {
  const options = mockedRequest.mock.calls[nth]?.[2];
  if (options === undefined) throw new Error(`no call ${nth}`);
  return options;
}

beforeEach(() => {
  mockedRequest.mockReset();
});

/**
 * Answer `parts` part PUTs. Part n answers token n+1, so the first part
 * carries the token the open answered with (`opened().token`, token-1).
 */
function wireParts(parts: number): void {
  for (let n = 1; n <= parts; n += 1) {
    mockedRequest.mockResolvedValueOnce(
      answers(200, { token: `token-${n + 1}`, partNumber: n, etag: `etag-${n}` }),
    );
  }
}

/** What the Worker measures over an object that landed. */
const MEASURED = {
  sha256: 'a'.repeat(64),
  sizeBytes: 1024,
  contentType: 'image/png',
};

/** When the upload's task runs out, as the caller worked it out. */
const DEADLINE_AT = 1_800_000_000_000;


// inner#1595: our server opens the upload with the ticket and the shared
// secret, once per ticket. Opening carries no upload id: it mints one, and the
// Worker opens a fresh multipart upload on every delivery, so a replay after a
// 5xx or no answer would leave one abandoned, holding parts R2 charges for.
describe('opening an upload at the ingest Worker', () => {
  const TICKET_TARGET = { ticket: 'signed-ticket', uploadUrl: WORKER_URL, partSize: PART_SIZE, totalParts: 2 };

  it('T20: posts the ticket and the secret once, unsafe to replay, bounded by the caller', async () => {
    mockedRequest.mockResolvedValueOnce(answers(200, { uploadId: 'u-1', token: 't-1' }));
    const bound = { timeoutMs: 1234 };

    const answer = await openUploadAtIngest(TICKET_TARGET, SECRET, bound);

    expect(mockedRequest).toHaveBeenCalledTimes(1);
    expect(urlOf(0)).toBe(`${WORKER_URL}/uploads`);
    expect(mockedRequest.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(headersOf(0)).toEqual({ 'x-upload-ticket': 'signed-ticket', 'x-ingest-secret': SECRET });
    expect(optionsOf(0).replaySafe).toBe(false);
    // inner#1595 R1: a timeout alone, so nothing outlives the open.
    expect(optionsOf(0)).not.toHaveProperty('signal');
    expect(optionsOf(0).timeoutMs).toBe(1234);
    expect(answer).toEqual({ uploadId: 'u-1', token: 't-1' });
  });

  // Moved here from `sendBytesToIngest`: a refused open is where no bytes are
  // sent, and the code the Worker named travels with the status.
  it('T21: rejects a refusal as UploadHttpError carrying the status and the named code', async () => {
    mockedRequest.mockResolvedValueOnce(answers(401, {}));
    const unnamed = openUploadAtIngest(TICKET_TARGET, SECRET, { timeoutMs: 1234 });
    await expect(unnamed).rejects.toBeInstanceOf(UploadHttpError);
    await expect(unnamed).rejects.toMatchObject({ status: 401, code: null });
    expect(mockedRequest).toHaveBeenCalledTimes(1);

    mockedRequest.mockReset();
    mockedRequest.mockResolvedValueOnce(answers(502, {}, 'store_failed'));
    const named = openUploadAtIngest(TICKET_TARGET, SECRET, { timeoutMs: 1234 });
    await expect(named).rejects.toBeInstanceOf(UploadHttpError);
    await expect(named).rejects.toMatchObject({ status: 502, code: 'store_failed' });
    expect(mockedRequest).toHaveBeenCalledTimes(1);
  });

  it('T22: hands the transport failure back as the same object when nothing answered', async () => {
    const NET = new TypeError('fetch failed');
    mockedRequest.mockRejectedValueOnce(NET);

    await expect(openUploadAtIngest(TICKET_TARGET, SECRET, { timeoutMs: 1234 })).rejects.toBe(NET);
  });
});

describe('T27: the main entry', () => {
  // The main entry is a hand-written export list: a symbol missing from it
  // typechecks inside this package and is undefined to every consumer.
  it('exports openUploadAtIngest and the OpenedIngestTarget type', () => {
    expect(typeof sharedEntry.openUploadAtIngest).toBe('function');
    const typed: OpenedIngestTarget = opened();
    expect(typed.uploadId).toBe('upload-1');
  });
});

describe('sending bytes to the ingest Worker', () => {
  // T24 replaces "opens the upload with the ticket our server signed": the
  // upload is already open, so the first request is part 1 on the given token.
  it('T24: starts at part 1 from the given token and never opens an upload', async () => {
    wireParts(3);

    const held = await sendBytesToIngest(fileOf(PART_SIZE * 2 + 10), opened({ totalParts: 3 }), cfg);

    expect(mockedRequest).toHaveBeenCalledTimes(3);
    for (const call of mockedRequest.mock.calls) {
      expect(call[1]?.method).toBe('PUT');
      expect(String(call[0]).endsWith('/uploads')).toBe(false);
    }
    expect(urlOf(0)).toBe(`${WORKER_URL}/uploads/upload-1/parts/1`);
    expect(headersOf(0)['x-upload-token']).toBe('token-1');
    expect(headersOf(1)['x-upload-token']).toBe('token-2');
    expect(headersOf(2)['x-upload-token']).toBe('token-3');
    expect(held).toEqual({
      uploadId: 'upload-1',
      token: 'token-4',
      parts: [
        { partNumber: 1, etag: 'etag-1' },
        { partNumber: 2, etag: 'etag-2' },
        { partNumber: 3, etag: 'etag-3' },
      ],
    });
  });

  it('T25: sends no ticket on any request, even when the caller passes one along', async () => {
    wireParts(3);
    await sendBytesToIngest(fileOf(PART_SIZE * 2 + 10), opened({ totalParts: 3 }), cfg);
    // A caller that spreads a ticket-bearing object in by mistake.
    wireParts(3);
    const leaky = Object.assign(opened({ totalParts: 3 }), { ticket: 'leak' });
    await sendBytesToIngest(fileOf(PART_SIZE * 2 + 10), leaky, cfg);

    expect(mockedRequest).toHaveBeenCalledTimes(6);
    for (let nth = 0; nth < 6; nth += 1) {
      expect(headersOf(nth)).not.toHaveProperty('x-upload-ticket');
    }
  });

  it('T26: sends nothing once the deadline has come, or once the caller has stopped', async () => {
    await expect(
      sendBytesToIngest(fileOf(1024), opened(), cfg, undefined, Date.now() - 1),
    ).rejects.toBeInstanceOf(DeadlinePassed);
    expect(mockedRequest).not.toHaveBeenCalled();

    const stop = new AbortController();
    stop.abort();
    await expect(
      sendBytesToIngest(fileOf(1024), opened(), cfg, undefined, undefined, stop.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockedRequest).not.toHaveBeenCalled();
  });

  it('reports the bytes landed after each part, so a page can show progress', async () => {
    wireParts(3);
    const landed: number[] = [];

    await sendBytesToIngest(fileOf(PART_SIZE * 2 + 700), opened({ totalParts: 3 }), cfg, (bytes) => {
      landed.push(bytes);
    });

    expect(landed).toEqual([PART_SIZE, PART_SIZE * 2, PART_SIZE * 2 + 700]);
  });

  it('cuts at the signed part size, and only the last part may be short', async () => {
    wireParts(3);

    await sendBytesToIngest(fileOf(PART_SIZE * 2 + 700), opened({ totalParts: 3 }), cfg);

    const sizes = [0, 1, 2].map((n) => {
      const init = mockedRequest.mock.calls[n]?.[1];
      return (init?.body as Blob).size;
    });
    expect(sizes).toEqual([PART_SIZE, PART_SIZE, 700]);
  });

  it('sends each part to the address for its own part number', async () => {
    wireParts(2);

    await sendBytesToIngest(fileOf(PART_SIZE + 10), opened({ totalParts: 2 }), cfg);

    expect(urlOf(0)).toBe('https://ingest.example.com/uploads/upload-1/parts/1');
    expect(urlOf(1)).toBe('https://ingest.example.com/uploads/upload-1/parts/2');
  });

  // The token rotates per part, so a leaked one can only write the next part
  // of this one upload.
  it('carries the token the previous part handed back', async () => {
    wireParts(2);

    await sendBytesToIngest(fileOf(PART_SIZE + 10), opened({ totalParts: 2 }), cfg);

    expect(headersOf(0)['x-upload-token']).toBe('token-1');
    expect(headersOf(1)['x-upload-token']).toBe('token-2');
  });

  // Nothing on the Worker's side remembers which parts landed, so what
  // finishes an upload is the list this side built up (design §6.1). Handing
  // it back rather than using it here is what lets our server finish for the
  // browser, which cannot hold the secret the Worker asks for.
  it('hands back what finishing this upload will need', async () => {
    wireParts(3);

    const held = await sendBytesToIngest(
      fileOf(PART_SIZE * 2 + 700),
      opened({ totalParts: 3 }),
      cfg,
    );

    expect(held).toEqual({
      uploadId: 'upload-1',
      token: 'token-4',
      parts: [
        { partNumber: 1, etag: 'etag-1' },
        { partNumber: 2, etag: 'etag-2' },
        { partNumber: 3, etag: 'etag-3' },
      ],
    });
  });

  it('stops once the last part has landed', async () => {
    wireParts(2);

    await sendBytesToIngest(fileOf(PART_SIZE + 10), opened({ totalParts: 2 }), cfg);

    // Two parts. A third delivery here would be a finish this caller may not
    // be able to authorise.
    expect(mockedRequest).toHaveBeenCalledTimes(2);
  });
});

describe('reading what the Worker measured', () => {
  it('reads the stored object with every absent number as none', () => {
    // A medium with no such number and an answer that never carried the field
    // are the same fact, so both read as none and every caller has one case.
    expect(ingestMeasurements.parse(MEASURED)).toEqual({
      ...MEASURED,
      width: null,
      height: null,
      durationSeconds: null,
      cover: null,
      upright: null,
    });
  });

  // The three numbers decide whether a node shows a resolution and a poster,
  // never whether the upload succeeded. So an answer this side cannot use
  // comes back as no such number, on every lane — the caller files what it was
  // given, and a value the column cannot hold would fail an upload whose bytes
  // are already stored and hashed.
  it.each([
    // `duration_seconds` is numeric(12,3), and its rule is about the value
    // AFTER rounding to three places — measured against the real database,
    // 999999999.9995 overflows and 999999999.99949 does not.
    ['a duration past what the column holds', { durationSeconds: 1_000_000_000 }],
    ['a duration the column rounds past its limit', { durationSeconds: 999_999_999.9995 }],
    ['a negative dimension', { width: -5 }],
    ['a fractional dimension', { height: 1.5 }],
    ['a dimension past what the column holds', { width: 2_147_483_648 }],
    ['a duration of zero', { durationSeconds: 0 }],
    ['a dimension that is not a number', { width: 'wide' }],
  ])('answers no number for %s', (_case, odd) => {
    const measured = ingestMeasurements.parse({ ...MEASURED, ...odd });

    expect(measured).toMatchObject({ width: null, height: null, durationSeconds: null });
  });

  // A picture with an EXIF orientation is registered as its upright copy,
  // stored beside it (inner#1367).
  it('reads the upright copy the Worker wrote for a tagged picture', () => {
    const upright = { storageKey: 'image/2026-10-10/1_x_upright.jpg', sizeBytes: 900, width: 3000, height: 4000 };

    expect(ingestMeasurements.parse({ ...MEASURED, upright }).upright).toEqual(upright);
  });

  // Filing the original in its place would put a sideways picture on the node,
  // so an upright copy that cannot be read makes the answer unusable.
  it('refuses an answer whose upright copy cannot be read', () => {
    const read = ingestMeasurements.safeParse({ ...MEASURED, upright: { storageKey: '', sizeBytes: -1 } });

    expect(read.success).toBe(false);
  });

  // A cover is its own asset row, so a half-described one cannot be filed.
  it('answers no cover when the one described is missing a field', () => {
    const measured = ingestMeasurements.parse({
      ...MEASURED,
      cover: { storageKey: 'video/k_cover.png', sizeBytes: 10 },
    });

    expect(measured.cover).toBeNull();
  });

  it.each([
    ['an ordinary running time', 12.25],
    ['the largest the column takes, which rounds just under', 999_999_999.99949],
  ])('keeps %s', (_case, durationSeconds) => {
    const measured = ingestMeasurements.parse({ ...MEASURED, width: 1920, height: 1080, durationSeconds });

    expect(measured).toMatchObject({ width: 1920, height: 1080, durationSeconds });
  });

  it('reads numbers sent as text', () => {
    const measured = ingestMeasurements.parse({
      ...MEASURED,
      width: '1920',
      height: '1080',
      durationSeconds: '12.25',
    });

    expect(measured).toMatchObject({ width: 1920, height: 1080, durationSeconds: 12.25 });
  });

  // These three decide whether the upload succeeded at all, so an answer
  // missing one of them is unusable rather than degraded.
  it('refuses an answer that carries no hash', () => {
    expect(ingestMeasurements.safeParse({ sizeBytes: 1024, contentType: 'image/png' }).success).toBe(false);
  });

  it('refuses an answer the ledger cannot be written from', () => {
    expect(ingestMeasurements.safeParse({ sha256: 'not-a-hash' }).success).toBe(false);
  });
});

// What the transport is told decides how many times a request is delivered and
// when one is given up on. Neither is visible in the response, so it is stated
// here or nowhere.
describe('what the shared transport is told', () => {
  // The test is whether a request names the upload it writes into. A part and
  // a completion do, so a repeat writes the same part under its own number or
  // is answered out of the ledger. Opening, which does not, is declared unsafe
  // in `openUploadAtIngest` (T20).
  it('declares the parts safe to replay', async () => {
    wireParts(2);

    await sendBytesToIngest(fileOf(PART_SIZE + 10), opened({ totalParts: 2 }), cfg);

    expect(optionsOf(0).replaySafe).toBe(true);
    expect(optionsOf(1).replaySafe).toBe(true);
  });

  // What a part gets when the Worker cannot store it is decided by two facts
  // held in different packages: the status the Worker answers with (5xx, held
  // in `packages/ingest/src/__tests__/upload-part.test.ts`) and what this side
  // declared about replaying a part. Neither one alone says whether the part
  // is sent again, so the pairing is stated here, against the declaration the
  // call above actually made.
  //
  // 410 is the answer the Worker used to give (#206 §4): a status this rule
  // never repeats, which turned one failed part into a failed upload.
  it('sends a part again when the Worker fails it, and never on a 410', async () => {
    wireParts(2);

    await sendBytesToIngest(fileOf(PART_SIZE + 10), opened({ totalParts: 2 }), cfg);
    const partIsReplaySafe = optionsOf(0).replaySafe;

    expect(
      decideRetry({ status: 502, replaySafe: partIsReplaySafe, attempt: 1 })
        .retry,
    ).toBe(true);
    expect(
      decideRetry({ status: 410, replaySafe: partIsReplaySafe, attempt: 1 })
        .retry,
    ).toBe(false);
  });

  // A part is cut only once its bytes stop moving (inner#1367), however long
  // a slow part that keeps moving takes. In a page the transport judges that
  // from upload progress.
  // A page holds no deadline; the Worker refuses a part past the upload's own,
  // so no total of ours is set and the transport's default never cuts a part.
  it('times each part by the idle window, with no total of its own', async () => {
    wireParts(2);

    await sendBytesToIngest(fileOf(PART_SIZE + 10), opened({ totalParts: 2 }), cfg);

    expect(optionsOf(0).idleTimeoutMs).toBe(cfg.uploadIdleTimeoutMs);
    expect(optionsOf(1).idleTimeoutMs).toBe(cfg.uploadIdleTimeoutMs);
    expect(optionsOf(0).timeoutMs).toBe(MAX_TIMER_MS);
    expect(optionsOf(1).timeoutMs).toBe(MAX_TIMER_MS);
  });

  // Node judges the same on the socket: the caller hands in a dispatcher that
  // times it, and the transport is given no idle window it cannot honour.
  it('sends parts through the dispatcher a backend caller hands in', async () => {
    wireParts(1);
    const dispatcher = { name: 'idle-socket' };

    await sendBytesToIngest(fileOf(10), opened({ dispatcher }), cfg);

    const init = mockedRequest.mock.calls[0]?.[1] as RequestInit & { dispatcher?: unknown };
    expect(init.dispatcher).toBe(dispatcher);
    expect(optionsOf(0).idleTimeoutMs).toBeUndefined();
  });

  // Every call on an upload is bounded by its task's deadline: the signal ends
  // it and its resends there, and each delivery may run until then, so the
  // transport's own default never cuts it sooner (inner#1367 §4.8c).
  it('bounds every call of a backend upload by its deadline', async () => {
    wireParts(2);
    const deadlineAt = Date.now() + 7_200_000;

    await sendBytesToIngest(
      fileOf(PART_SIZE + 10),
      opened({ totalParts: 2 }),
      cfg,
      undefined,
      deadlineAt,
    );

    for (const nth of [0, 1]) {
      expect(optionsOf(nth).signal).toBeInstanceOf(AbortSignal);
      expect(optionsOf(nth).timeoutMs).toBeGreaterThan(7_190_000);
      expect(optionsOf(nth).timeoutMs).toBeLessThanOrEqual(7_200_000);
    }
  });
});

// The read a cover or an avatar skipped at finish, asked for afterwards by our
// worker (#299). The object already stands; this only asks what it measures.
describe('reading a stored object', () => {
  const ABOUT = {
    storageKey: 'image/2026-10-01/1_cover.jpg',
    contentType: 'image/jpeg',
    deadlineAt: DEADLINE_AT,
  };

  it('waits until the deadline and no shorter', async () => {
    mockedRequest.mockResolvedValueOnce(answers(200, { width: 800, height: 450 }));

    await readStoredMediaAtIngest(WORKER_URL, SECRET, { ...ABOUT, deadlineAt: Date.now() + 7_200_000 });

    expect(optionsOf(0).signal).toBeInstanceOf(AbortSignal);
    expect(optionsOf(0).timeoutMs).toBeGreaterThan(7_190_000);
  });

  it('names the media endpoint and presents the shared secret', async () => {
    mockedRequest.mockResolvedValueOnce(answers(200, { width: 800, height: 450 }));

    await readStoredMediaAtIngest(WORKER_URL, SECRET, ABOUT);

    expect(urlOf(0)).toBe(`${WORKER_URL}/media`);
    expect(headersOf(0)).toMatchObject({
      'x-ingest-secret': SECRET,
      'content-type': 'application/json',
    });
  });

  it('sends the key, the type the ledger recorded and the deadline', async () => {
    mockedRequest.mockResolvedValueOnce(answers(200, { width: 800, height: 450 }));

    await readStoredMediaAtIngest(WORKER_URL, SECRET, ABOUT);

    expect(JSON.parse(String(mockedRequest.mock.calls[0]?.[1]?.body))).toEqual(ABOUT);
  });

  // Reading writes nothing, so a repeat costs one more container run and
  // nothing else.
  it('tells the transport that sending it again is safe', async () => {
    mockedRequest.mockResolvedValueOnce(answers(200, { width: 800, height: 450 }));

    await readStoredMediaAtIngest(WORKER_URL, SECRET, ABOUT);

    expect(optionsOf(0).replaySafe).toBe(true);
  });

  it('answers the three numbers, each unusable one as none', async () => {
    mockedRequest.mockResolvedValueOnce(
      answers(200, { width: '800', height: -1, durationSeconds: null }),
    );

    const read = await readStoredMediaAtIngest(WORKER_URL, SECRET, ABOUT);

    expect(read).toEqual({ width: 800, height: null, durationSeconds: null });
  });

  it('carries the status when the Worker refuses', async () => {
    mockedRequest.mockResolvedValueOnce(answers(404, {}));

    await expect(
      readStoredMediaAtIngest(WORKER_URL, SECRET, ABOUT),
    ).rejects.toMatchObject({ status: 404 });
  });

  // The deferred read of a cover or an avatar and the backfill both ask for a
  // preview (inner#1320), and the backfill needs to know what became of it.
  it('asks for a preview and answers what became of it', async () => {
    mockedRequest.mockResolvedValueOnce(
      answers(200, { width: 800, height: 450, durationSeconds: null, preview: 'generated' }),
    );

    const read = await readStoredMediaAtIngest(WORKER_URL, SECRET, {
      ...ABOUT,
      wantPreview: true,
    });

    expect(JSON.parse(String(mockedRequest.mock.calls[0]?.[1]?.body))).toMatchObject({
      wantPreview: true,
    });
    expect(read).toEqual({
      width: 800,
      height: 450,
      durationSeconds: null,
      preview: 'generated',
    });
  });

  // The audio-peaks job asks for peaks the same way (inner#1305) and retries
  // when they came back failed.
  it('asks for peaks and answers what became of them', async () => {
    mockedRequest.mockResolvedValueOnce(
      answers(200, { width: null, height: null, durationSeconds: 61, peaks: 'failed' }),
    );

    const read = await readStoredMediaAtIngest(WORKER_URL, SECRET, {
      ...ABOUT,
      wantPeaks: true,
    });

    expect(JSON.parse(String(mockedRequest.mock.calls[0]?.[1]?.body))).toMatchObject({
      wantPeaks: true,
    });
    expect(read).toEqual({ width: null, height: null, durationSeconds: 61, peaks: 'failed' });
  });

  it('reads a peaks outcome it does not know as none given', async () => {
    mockedRequest.mockResolvedValueOnce(
      answers(200, { width: null, height: null, durationSeconds: 61, peaks: 'maybe' }),
    );

    const read = await readStoredMediaAtIngest(WORKER_URL, SECRET, { ...ABOUT, wantPeaks: true });

    expect(read).not.toHaveProperty('peaks');
  });

  it('reads an outcome it does not know as none given', async () => {
    mockedRequest.mockResolvedValueOnce(
      answers(200, { width: 800, height: 450, durationSeconds: null, preview: 'maybe' }),
    );

    const read = await readStoredMediaAtIngest(WORKER_URL, SECRET, {
      ...ABOUT,
      wantPreview: true,
    });

    expect(read).not.toHaveProperty('preview');
  });
});

describe('when the Worker refuses', () => {
  // "Sends no bytes when the upload cannot be opened" and "carries no reason
  // when the answer named none" moved to `openUploadAtIngest` (T21): opening
  // is no longer a step of `sendBytesToIngest`; T21 also holds the named
  // reason travelling with the status.

  it('stops at a refused part instead of sending the rest', async () => {
    mockedRequest.mockResolvedValueOnce(
      answers(200, { token: 'token-2', partNumber: 1, etag: 'etag-1' }),
    );
    mockedRequest.mockResolvedValueOnce(answers(400, {}));

    await expect(
      sendBytesToIngest(fileOf(PART_SIZE * 2 + 10), opened({ totalParts: 3 }), cfg),
    ).rejects.toThrow();

    expect(mockedRequest).toHaveBeenCalledTimes(2);
  });
});

// inner#1006 §4.7 (W08): a transfer upload is cancelled when its chat turn is
// stopped, so `sendBytesToIngest` takes an optional signal, checks it between
// parts and hands it to each part request. The design names no position for
// the new parameter; it is taken here as the next positional one, after
// `deadlineAt`.
describe('W08 stopping an upload between parts', () => {
  it('throws AbortError, sends no further part, and hands the first part the signal', async () => {
    wireParts(3);
    const stop = new AbortController();

    const sent = sendBytesToIngest(
      fileOf(PART_SIZE * 2 + 700),
      opened({ totalParts: 3 }),
      cfg,
      (bytes) => {
        if (bytes === PART_SIZE) stop.abort();
      },
      undefined,
      stop.signal,
    );

    await expect(sent).rejects.toMatchObject({ name: 'AbortError' });
    // The first part, and nothing after the abort.
    expect(mockedRequest).toHaveBeenCalledTimes(1);
    expect(urlOf(0)).toBe('https://ingest.example.com/uploads/upload-1/parts/1');
    expect(optionsOf(0).signal).toBe(stop.signal);
  });
});
