// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The routes an Agent turn reads media and pages through (inner#2072 design 4.5
 * "MediaContainer、WebReader", 4.8 keyed routes, F8, acceptance 16).
 *
 * The server no longer holds a long call while a container cold-starts: it
 * starts a read under a request id with a waiter (`{inbox, key}`), the object
 * writes a completion message when the read ends, and the server reads the
 * result by request id; a stop cancels by request id. All need the shared
 * secret.
 *
 * | Route | Object |
 * |---|---|
 * | `POST /page-reads` (`startPageReadAtIngest`) | `WEB_READER`, one instance per request id |
 * | `GET /page-reads/{requestId}` (`readPageReadResultAtIngest`) | same |
 * | `POST /page-reads/{requestId}/cancel` (`cancelPageReadAtIngest`) | same |
 * | `POST /media-reads` (`startMediaReadAtIngest`) | `MEDIA`, one instance per storage key |
 * | `GET /media-reads/{requestId}?storageKey=` (`readMediaReadResultAtIngest`) | same |
 * | `POST /media-reads/{requestId}/cancel` (`cancelMediaReadAtIngest`) | same |
 *
 * A start whose deadline has passed is refused with 409 and reaches no
 * object, so nothing starts. The result route answers the request's record
 * (kept until `retentionMs`, the server's `request_retention_ms`, which the
 * start carries) and 404 once there is none.
 *
 * The container classes cannot be constructed in this pool, so both
 * namespaces are stand-ins; what is asserted is the route in front of them and
 * the object RPC it uses: `startRequest(input)`, `requestResult(requestId)`,
 * `cancelRequest(requestId, deadlineAt?)`.
 */

import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { ReadPagesRequest } from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { send, workflowEnv } from "../workflows/__tests__/helpers/workflow-env.js";

const ORIGIN = "https://ingest.example.com";
const SECRET = { "x-ingest-secret": env.INGEST_SHARED_SECRET, "content-type": "application/json" };
const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const RETENTION_MS = 600_000;

/** What one stand-in object was asked. */
interface ObjectCalls {
  started: unknown[];
  resulted: string[];
  cancelled: { requestId: string; deadlineAt?: number }[];
  stopped: number;
}

/** A stand-in namespace and what reached it, by instance name. */
interface StandIn {
  namespace: { idFromName: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
  objects: Map<string, ObjectCalls>;
  /** What `requestResult` answers, by request id. */
  records: Map<string, unknown>;
}

/**
 * A namespace whose objects record the read-request RPC.
 * @returns It.
 */
function standIn(): StandIn {
  const objects = new Map<string, ObjectCalls>();
  const records = new Map<string, unknown>();
  const callsOf = (name: string): ObjectCalls => {
    let calls = objects.get(name);
    if (calls === undefined) {
      calls = { started: [], resulted: [], cancelled: [], stopped: 0 };
      objects.set(name, calls);
    }
    return calls;
  };
  const namespace = {
    idFromName: vi.fn((name: string) => ({ name })),
    get: vi.fn((id: { name: string }) => {
      const calls = callsOf(id.name);
      return {
        startRequest: (input: unknown): Promise<{ refused: boolean }> => {
          calls.started.push(input);
          return Promise.resolve({ refused: false });
        },
        requestResult: (requestId: string): Promise<unknown> => {
          calls.resulted.push(requestId);
          return Promise.resolve(records.get(requestId) ?? null);
        },
        cancelRequest: (requestId: string, deadlineAt?: number): Promise<void> => {
          calls.cancelled.push({ requestId, ...(deadlineAt !== undefined && { deadlineAt }) });
          return Promise.resolve();
        },
        stop: (): Promise<void> => {
          calls.stopped += 1;
          return Promise.resolve();
        },
        destroy: (): Promise<void> => {
          calls.stopped += 1;
          return Promise.resolve();
        },
      };
    }),
  };
  return { namespace, objects, records };
}

/**
 * The bindings with both reader namespaces stood in.
 * @returns The bindings and the two stand-ins.
 */
function bindings(): { e: Env; media: StandIn; pages: StandIn } {
  const media = standIn();
  const pages = standIn();
  return { e: workflowEnv({ MEDIA: media.namespace, WEB_READER: pages.namespace }).env, media, pages };
}

/**
 * A request id nothing else uses.
 * @returns It.
 */
function requestId(): string {
  return `turn-${crypto.randomUUID()}:read-1`;
}

/**
 * A page-read start body.
 * @param id - The request id.
 * @param deadlineAt - Its deadline.
 * @returns The body.
 */
function pageStart(id: string, deadlineAt = Date.now() + 60_000): ReadPagesRequest & Record<string, unknown> {
  return {
    urls: ["https://example.com/a"],
    deadlineAt,
    pageTimeoutMs: 20_000,
    settleMs: 8_000,
    concurrency: 6,
    maxBytes: 10_000_000,
    requestId: id,
    waiter: { inbox: INBOX, key: id },
    retentionMs: RETENTION_MS,
  };
}

/**
 * A media-read start body.
 * @param id - The request id.
 * @param storageKey - The object to read.
 * @param deadlineAt - Its deadline.
 * @returns The body.
 */
function mediaStart(id: string, storageKey: string, deadlineAt = Date.now() + 60_000): Record<string, unknown> {
  return {
    requestId: id,
    waiter: { inbox: INBOX, key: id },
    storageKey,
    contentType: "image/png",
    deadlineAt,
    retentionMs: RETENTION_MS,
  };
}

/**
 * POST a JSON body.
 * @param e - The bindings.
 * @param path - The path.
 * @param body - The body.
 * @param headers - The headers.
 * @returns The answer.
 */
function post(e: Env, path: string, body: unknown, headers: Record<string, string> = SECRET): Promise<Response> {
  return send(e, new Request(`${ORIGIN}${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
}

/**
 * GET a path.
 * @param e - The bindings.
 * @param path - The path.
 * @returns The answer.
 */
function get(e: Env, path: string): Promise<Response> {
  return send(e, new Request(`${ORIGIN}${path}`, { headers: SECRET }));
}

describe("starting a page read", () => {
  it("starts the read in the request's own reader under its request id, waiter, deadline and retention, answering 202", async () => {
    const { e, pages } = bindings();
    const id = requestId();

    const response = await post(e, "/page-reads", pageStart(id));

    expect(response.status).toBe(202);
    expect([...pages.objects.keys()]).toEqual([id]);
    expect(pages.objects.get(id)?.started).toEqual([
      expect.objectContaining({
        requestId: id,
        waiter: { inbox: INBOX, key: id },
        deadlineAt: expect.any(Number),
        retentionMs: RETENTION_MS,
        urls: ["https://example.com/a"],
      }),
    ]);
  });

  it("refuses a start whose deadline has passed with 409 and takes no reader", async () => {
    const { e, pages } = bindings();

    const response = await post(e, "/page-reads", pageStart(requestId(), Date.now() - 1));

    expect(response.status).toBe(409);
    expect(pages.namespace.get).not.toHaveBeenCalled();
  });

  it("answers 401 without the shared secret and takes no reader", async () => {
    const { e, pages } = bindings();

    const response = await post(e, "/page-reads", pageStart(requestId()), { "content-type": "application/json" });

    expect(response.status).toBe(401);
    expect(pages.namespace.get).not.toHaveBeenCalled();
  });

  it("answers 400 for a start without a waiter", async () => {
    const { e, pages } = bindings();
    const { waiter: _waiter, ...withoutWaiter } = pageStart(requestId());

    const response = await post(e, "/page-reads", withoutWaiter);

    expect(response.status).toBe(400);
    expect(pages.namespace.get).not.toHaveBeenCalled();
  });
});

describe("reading a page read's result", () => {
  it("answers the request's record from its own reader", async () => {
    const { e, pages } = bindings();
    const id = requestId();
    const pagesRead = { pages: [{ url: "https://example.com/a", status: "ok", httpStatus: 200, kind: "html", text: "# A" }], usage: { wallMs: 10, cpuUsec: 20 } };
    pages.records.set(id, { requestId: id, state: "done", deadlineAt: Date.now() + 60_000, result: pagesRead, failure: null, retryable: false });

    const response = await get(e, `/page-reads/${encodeURIComponent(id)}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ state: "done", result: pagesRead });
    expect(pages.objects.get(id)?.resulted).toEqual([id]);
  });

  it("answers 404 once the reader holds no record for the request, having asked that reader", async () => {
    const { e, pages } = bindings();
    const id = requestId();

    const response = await get(e, `/page-reads/${encodeURIComponent(id)}`);

    expect(response.status).toBe(404);
    expect(pages.objects.get(id)?.resulted).toEqual([id]);
  });
});

describe("cancelling a page read", () => {
  it("cancels the request in its own reader by request id", async () => {
    const { e, pages } = bindings();
    const id = requestId();
    const deadlineAt = Date.now() + 60_000;

    const response = await post(e, `/page-reads/${encodeURIComponent(id)}/cancel`, { deadlineAt });

    expect(response.status).toBe(200);
    expect(pages.objects.get(id)?.cancelled).toEqual([{ requestId: id, deadlineAt }]);
  });
});

describe("starting a media read", () => {
  it("starts the read in the storage key's media object under its request id, waiter, deadline and retention, answering 202", async () => {
    const { e, media } = bindings();
    const id = requestId();
    const storageKey = `image/2026-11-19/${crypto.randomUUID()}.png`;

    const response = await post(e, "/media-reads", mediaStart(id, storageKey));

    expect(response.status).toBe(202);
    expect([...media.objects.keys()]).toEqual([storageKey]);
    expect(media.objects.get(storageKey)?.started).toEqual([
      expect.objectContaining({
        requestId: id,
        waiter: { inbox: INBOX, key: id },
        storageKey,
        contentType: "image/png",
        retentionMs: RETENTION_MS,
      }),
    ]);
  });

  it("hands on the MP3 wanted of an audio, and answers 400 for one it cannot make", async () => {
    const { e, media } = bindings();
    const storageKey = `audio/2026-11-19/${crypto.randomUUID()}.m4a`;
    const start = { ...mediaStart(requestId(), storageKey), contentType: "audio/mp4" };

    expect((await post(e, "/media-reads", { ...start, modelAudio: { version: 1, kbps: 9 } })).status).toBe(400);
    expect(media.namespace.get).not.toHaveBeenCalled();
    expect((await post(e, "/media-reads", { ...start, modelAudio: { version: 1, kbps: 192 } })).status).toBe(202);
    expect(media.objects.get(storageKey)?.started).toEqual([expect.objectContaining({ modelAudio: { version: 1, kbps: 192 } })]);
  });

  it("refuses a start whose deadline has passed with 409 and reaches no media object", async () => {
    const { e, media } = bindings();

    const response = await post(e, "/media-reads", mediaStart(requestId(), "image/2026-11-19/late.png", Date.now() - 1));

    expect(response.status).toBe(409);
    expect(media.namespace.get).not.toHaveBeenCalled();
  });
});

describe("reading a media read's result", () => {
  it("answers the request's record from the storage key's media object", async () => {
    const { e, media } = bindings();
    const id = requestId();
    const storageKey = `image/2026-11-19/${crypto.randomUUID()}.png`;
    const read = { width: 32, height: 32, durationSeconds: null };
    media.records.set(id, { requestId: id, state: "done", deadlineAt: Date.now() + 60_000, result: read, failure: null, retryable: false });

    const response = await get(e, `/media-reads/${encodeURIComponent(id)}?storageKey=${encodeURIComponent(storageKey)}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ state: "done", result: read });
    expect(media.objects.get(storageKey)?.resulted).toEqual([id]);
  });

  it("answers 404 once the media object holds no record for the request, having asked that object", async () => {
    const { e, media } = bindings();
    const id = requestId();
    const storageKey = `image/2026-11-19/${crypto.randomUUID()}.png`;

    const response = await get(e, `/media-reads/${encodeURIComponent(id)}?storageKey=${encodeURIComponent(storageKey)}`);

    expect(response.status).toBe(404);
    expect(media.objects.get(storageKey)?.resulted).toEqual([id]);
  });
});

describe("cancelling a media read", () => {
  it("cancels only that request in the storage key's media object and leaves the object's container alone", async () => {
    // Every read of one file shares its MediaContainer, so a stop must not
    // stop the container another read is using.
    const { e, media } = bindings();
    const id = requestId();
    const storageKey = `image/2026-11-19/${crypto.randomUUID()}.png`;

    const response = await post(e, `/media-reads/${encodeURIComponent(id)}/cancel`, { storageKey });

    expect(response.status).toBe(200);
    expect(media.objects.get(storageKey)?.cancelled.map((c) => c.requestId)).toEqual([id]);
    expect(media.objects.get(storageKey)?.stopped).toBe(0);
  });
});
