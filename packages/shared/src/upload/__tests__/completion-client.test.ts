// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The keyed calls whose answer nobody reads (inner#2072).
 *
 * The ingest Worker answers `POST /page-reads` and `POST /media-reads` with an
 * empty 202, and a call whose result is discarded must not read the body as
 * JSON: doing so threw `Unexpected end of JSON input` and failed every Agent
 * page and picture read. Each of these calls goes through `tellWorker`, which
 * keeps the refusal handling of `askWorker` and never parses the body.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { httpRequest } from '@shared/http/request.js';
import { INGEST_FAILURE_HEADER } from '@shared/upload/ingest-failure.js';
import { UploadHttpError, tellWorker } from '@shared/upload/ingest-client.js';
import type { HalfWidthRoll } from '@shared/upload/completion.js';
import * as completionClient from '@shared/upload/completion-client.js';
import {
  ackCompletionsAtIngest,
  cancelMediaReadAtIngest,
  cancelPageReadAtIngest,
  pullCompletionsAtIngest,
  startFetchAtIngest,
  startMediaMeasureAtIngest,
  startMediaReadAtIngest,
  startPageReadAtIngest,
  startUploadFinishAtIngest,
  terminateWorkflowInstanceAtIngest,
} from '@shared/upload/completion-client.js';

vi.mock('@shared/http/request.js', () => ({ httpRequest: vi.fn() }));

const mockedRequest = vi.mocked(httpRequest);

const BASE = 'https://ingest.example.com';
const SECRET = 'shared-secret';
const DEADLINE = 4_102_444_800_000;
const WAITER = { inbox: '00000000-0000-4000-8000-000000000001', key: 'turn-1' };

/** Each call whose answer is discarded, invoked with a minimal valid request. */
const calls: { name: string; run: () => Promise<unknown> }[] = [
  {
    name: 'startUploadFinishAtIngest',
    run: () =>
      startUploadFinishAtIngest(BASE, { uploadId: 'up-1', token: 'tok', parts: [] }, SECRET, {
        coverKey: 'cover/1.jpg',
        deadlineAt: DEADLINE,
        budgetMs: 7_200_000,
        limits: { uprightJpegQuality: 90, uprightMaxBytes: 1_000_000 },
      }),
  },
  {
    name: 'startFetchAtIngest',
    run: () =>
      startFetchAtIngest(BASE, SECRET, {
        storageKey: 'k',
        ticket: 't',
        url: 'https://example.com/a.png',
        deadlineAt: DEADLINE,
        budgetMs: 7_200_000,
      }),
  },
  { name: 'terminateWorkflowInstanceAtIngest', run: () => terminateWorkflowInstanceAtIngest(BASE, SECRET, 'up_1') },
  {
    name: 'ackCompletionsAtIngest',
    run: () => ackCompletionsAtIngest(BASE, SECRET, { outbox: 'completions', acks: [{ lease_id: 'l-1' }], retries: [] }),
  },
  {
    name: 'startPageReadAtIngest',
    run: () =>
      startPageReadAtIngest(BASE, SECRET, {
        urls: ['https://example.com/'],
        deadlineAt: DEADLINE,
        pageTimeoutMs: 1000,
        settleMs: 0,
        concurrency: 1,
        maxBytes: 1000,
        requestId: 'req-1',
        waiter: WAITER,
      }),
  },
  {
    name: 'cancelPageReadAtIngest',
    run: () => cancelPageReadAtIngest(BASE, SECRET, { requestId: 'req-1', deadlineAt: DEADLINE }),
  },
  {
    name: 'startMediaReadAtIngest',
    run: () =>
      startMediaReadAtIngest(BASE, SECRET, {
        requestId: 'req-1',
        waiter: WAITER,
        storageKey: 'k',
        contentType: 'image/png',
        deadlineAt: DEADLINE,
      }),
  },
  {
    name: 'cancelMediaReadAtIngest',
    run: () => cancelMediaReadAtIngest(BASE, SECRET, { storageKey: 'k', requestId: 'req-1' }),
  },
];

/** A reply with no body, as the Worker sends a 202 from a read start. */
function empty(status: number): Response {
  return new Response(null, { status });
}

/** A refusal naming `code` in the failure header. */
function refused(status: number, code: string): Response {
  return new Response('refused', { status, headers: { [INGEST_FAILURE_HEADER]: code } });
}

beforeEach(() => {
  mockedRequest.mockReset();
});

describe('a call whose answer is discarded', () => {
  describe.each(calls)('$name', ({ run }) => {
    it.each([202, 200])('resolves on an empty %i reply', async (status) => {
      mockedRequest.mockResolvedValueOnce(empty(status));

      await run();
    });

    it('still rejects a refusal with its status and named code', async () => {
      mockedRequest.mockResolvedValueOnce(refused(503, 'reader_not_started'));

      const failure = await run().then(
        () => null,
        (err: unknown) => err,
      );

      expect(failure).toBeInstanceOf(UploadHttpError);
      expect(failure).toMatchObject({ status: 503, code: 'reader_not_started' });
    });
  });
});

describe('tellWorker', () => {
  const init = { method: 'POST', headers: { 'x-ingest-secret': SECRET } };

  it('resolves on an empty 202', async () => {
    mockedRequest.mockResolvedValueOnce(empty(202));

    await expect(tellWorker(`${BASE}/page-reads`, init, { replaySafe: true })).resolves.toBeUndefined();
  });

  it('resolves on a 2xx with a JSON body, ignoring it', async () => {
    mockedRequest.mockResolvedValueOnce(Response.json({ ok: true }));

    await expect(tellWorker(`${BASE}/completions/ack`, init, { replaySafe: true })).resolves.toBeUndefined();
  });

  it('rejects a refusal with its status and named code', async () => {
    mockedRequest.mockResolvedValueOnce(refused(409, 'store_failed'));

    const failure = await tellWorker(`${BASE}/page-reads`, init, { replaySafe: true }).then(
      () => null,
      (err: unknown) => err,
    );

    expect(failure).toBeInstanceOf(UploadHttpError);
    expect(failure).toMatchObject({ status: 409, code: 'store_failed' });
  });

  it('hands the transport the url, the request and the replay flag unchanged', async () => {
    mockedRequest.mockResolvedValueOnce(empty(202));

    await tellWorker(`${BASE}/page-reads`, init, { replaySafe: true });

    expect(mockedRequest).toHaveBeenCalledWith(`${BASE}/page-reads`, init, expect.objectContaining({ replaySafe: true }));
  });
});

// inner#2072: a model run's inline output finishes in an up_ instance whose messages wake the generation job.
describe('startUploadFinishAtIngest', () => {
  it('names the waiter its instance writes into each message', async () => {
    mockedRequest.mockResolvedValueOnce(empty(202));
    const waiter = { queue: 'tasks', jobId: 'job-1' };

    await startUploadFinishAtIngest(BASE, { uploadId: 'up-1', token: 'tok', parts: [] }, SECRET, {
      coverKey: 'cover/1.jpg',
      deadlineAt: DEADLINE,
      budgetMs: 7_200_000,
      limits: { uprightJpegQuality: 90, uprightMaxBytes: 1_000_000 },
      waiter,
    });

    const init = mockedRequest.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toMatchObject({ waiter });
  });
});

// inner#2048: a pull that lands on a planned tool's model step says which run, which step
// and which kind of landing, and the Worker writes it back unchanged into its message.
describe('startFetchAtIngest', () => {
  const STEP_OUTPUT = { kind: 'derived', taskId: '50000000-0000-4000-8000-000000000001', stepId: '60000000-0000-4000-8000-000000000001' } as const;

  it('sends the model step it lands on as stepOutput, beside the waiter, and keeps the ticket in its header', async () => {
    mockedRequest.mockResolvedValueOnce(empty(202));
    const waiter = { queue: 'tasks', jobId: STEP_OUTPUT.taskId };

    await startFetchAtIngest(BASE, SECRET, {
      storageKey: 'k', ticket: 't', url: 'https://example.com/a.mp4', deadlineAt: DEADLINE, budgetMs: 7_200_000, waiter, stepOutput: STEP_OUTPUT,
    });

    const init = mockedRequest.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ waiter, stepOutput: STEP_OUTPUT });
    expect(body).not.toHaveProperty('ticket');
    expect(new Headers(init.headers).get('x-upload-ticket')).toBe('t');
  });

  it('sends no stepOutput for a pull that lands on no model step', async () => {
    mockedRequest.mockResolvedValueOnce(empty(202));

    await startFetchAtIngest(BASE, SECRET, { storageKey: 'k', ticket: 't', url: 'https://example.com/a.png', deadlineAt: DEADLINE, budgetMs: 7_200_000 });

    const init = mockedRequest.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).not.toHaveProperty('stepOutput');
  });
});

// inner#1696: a Worker released before rolling existed ignores the field and stores the picture with its seam open.
describe('asking for a picture rolled half its width', () => {
  const starts = {
    finish: (rollHalfWidth: HalfWidthRoll = true) => startUploadFinishAtIngest(BASE, { uploadId: 'up-1', token: 'tok', parts: [] }, SECRET, { deadlineAt: DEADLINE, budgetMs: 7_200_000, rollHalfWidth }),
    fetch: (rollHalfWidth: HalfWidthRoll = true) => startFetchAtIngest(BASE, SECRET, { storageKey: 'k', ticket: 't', url: 'https://example.com/a.png', deadlineAt: DEADLINE, budgetMs: 7_200_000, rollHalfWidth }),
  };

  it.each(Object.entries(starts))('is accepted by a %s whose Worker says it will roll it', async (_route, start) => {
    mockedRequest.mockResolvedValueOnce(Response.json({ instanceId: 'x', rollHalfWidth: true }, { status: 202 }));

    await expect(start()).resolves.toBeUndefined();
    expect(JSON.parse(String((mockedRequest.mock.calls[0]?.[1] as RequestInit).body))).toMatchObject({ rollHalfWidth: true });
  });

  it.each(Object.entries(starts))('says in a %s which picture a repaired one is laid into', async (_route, start) => {
    mockedRequest.mockResolvedValueOnce(Response.json({ instanceId: 'x', rollHalfWidth: true }, { status: 202 }));

    await start({ repairOf: 'image/1_upright.png' });

    expect(JSON.parse(String((mockedRequest.mock.calls[0]?.[1] as RequestInit).body))).toMatchObject({ rollHalfWidth: { repairOf: 'image/1_upright.png' } });
  });

  it.each(Object.entries(starts))('is refused by a %s whose Worker does not say so', async (_route, start) => {
    mockedRequest.mockResolvedValueOnce(Response.json({ instanceId: 'x' }, { status: 202 }));

    await expect(start()).rejects.toThrow(UploadHttpError);
  });
});

// inner#2379: our worker asks for one more read of an asset whose media could not be read.
describe('startMediaMeasureAtIngest', () => {
  it('posts the object, its cover key, the due time and the budget with the secret', async () => {
    mockedRequest.mockResolvedValueOnce(empty(202));
    const asked = { storageKey: 'video/1.mp4', contentType: 'video/mp4', coverKey: 'video/1_cover.png', dueAt: 1_790_000_000_000, budgetMs: 7_200_000 };

    await startMediaMeasureAtIngest(BASE, SECRET, asked);

    const [url, init] = mockedRequest.mock.calls[0]!;
    expect(url).toBe(`${BASE}/media-measures`);
    expect(new Headers(init.headers).get('x-ingest-secret')).toBe(SECRET);
    expect(JSON.parse(String(init.body))).toEqual(asked);
  });
});

describe('restarting an instance', () => {
  it('has no call: an errored instance is settled as failed, never restarted', () => {
    expect(completionClient).not.toHaveProperty('restartWorkflowInstanceAtIngest');
  });
});

// A stop must reach the request in flight: the caller's signal goes to the transport's `options.signal`, since
// `httpRequest` replaces any `init.signal` with its own per-delivery one. Run through the real transport over a
// stubbed fetch, so a signal that only rides on `init` is dropped exactly as it is in production.
describe('a call that takes the caller\'s stop signal', () => {
  /** How long after the abort the call has to settle. */
  const SETTLE_MS = 200;

  const stoppable: { name: string; behaviour: string; run: (signal: AbortSignal) => Promise<unknown>; answer: () => Response }[] = [
    {
      name: 'pullCompletionsAtIngest',
      behaviour: 'stops the pull in flight when the caller\'s signal aborts',
      run: (signal) =>
        pullCompletionsAtIngest(BASE, SECRET, { outbox: 'completions', batch_size: 10, visibility_timeout_ms: 60_000, wait_ms: 20_000 }, signal),
      answer: () => Response.json({ messages: [] }),
    },
  ];

  /**
   * A fetch that never answers, and rejects only when the signal it was handed aborts.
   * @param _url - Ignored.
   * @param init - The request; its signal is the only way out.
   * @returns A promise that settles only on that signal's abort.
   */
  function hangUntilAborted(_url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  }

  /**
   * Whether a call settles within `ms` of real time, and how.
   * @param call - The call.
   * @param ms - The window.
   * @returns `pending` when it has not settled, otherwise what it settled with.
   */
  async function settleWithin(call: Promise<unknown>, ms: number): Promise<'pending' | { rejected: boolean; error: unknown }> {
    const outcome = call.then(
      () => ({ rejected: false, error: null }),
      (error: unknown) => ({ rejected: true, error }),
    );
    return Promise.race([outcome, new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), ms))]);
  }

  beforeEach(async () => {
    const actual = await vi.importActual<{ httpRequest: typeof httpRequest }>('@shared/http/request.js');
    mockedRequest.mockImplementation(actual.httpRequest);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe.each(stoppable)('$name', ({ behaviour, run, answer }) => {
    it(behaviour, async () => {
      const fetchStub = vi.fn(hangUntilAborted);
      vi.stubGlobal('fetch', fetchStub);
      const controller = new AbortController();

      const call = run(controller.signal);
      await vi.waitFor(() => expect(fetchStub).toHaveBeenCalledTimes(1));
      controller.abort(new Error('stopping'));

      const outcome = await settleWithin(call, SETTLE_MS);
      expect(outcome).not.toBe('pending');
      expect(outcome).toMatchObject({ rejected: true });
      expect(fetchStub).toHaveBeenCalledTimes(1);
    });

    it('still succeeds when the caller\'s signal never aborts', async () => {
      const fetchStub = vi.fn(() => Promise.resolve(answer()));
      vi.stubGlobal('fetch', fetchStub);

      const outcome = await settleWithin(run(new AbortController().signal), SETTLE_MS);

      expect(outcome).toEqual({ rejected: false, error: null });
      expect(fetchStub).toHaveBeenCalledTimes(1);
    });
  });
});
