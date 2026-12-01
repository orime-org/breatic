// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The text mini-tool client (inner#1860, design §5.1): the request body the
 * server's new contract reads, the frames it streams back (`text_delta`
 * carries JSON `{"text": ...}` so a newline no longer breaks the frame), a
 * stream that closes with neither `done` nor `error` reported as a failure
 * (E14), and the budgets read from `GET /mini-tools/text/config`.
 *
 * The transport underneath is replaced at the library, the way `sse.test.ts`
 * does it, so the client's own parsing and the wrapper between run for real.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchEventSourceMock = vi.hoisted(() => vi.fn());
vi.mock('@microsoft/fetch-event-source', () => ({ fetchEventSource: fetchEventSourceMock }));
const checkStaleRelease = vi.hoisted(() => vi.fn((_reason: unknown) => Promise.resolve(false)));
vi.mock('@web/data/deployment/stale-release', () => ({ checkStaleRelease }));
const apiGet = vi.hoisted(() => vi.fn());
vi.mock('@web/data/api/request', () => ({ apiGet }));

import { textToolsApi, type TextStreamEvent } from '@web/data/api/text-tools';

/** What the library is handed, as far as these cases drive it. */
interface LibraryOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  onopen?: (response: Response) => Promise<void> | void;
  onmessage?: (message: { event: string; data: string; id: string }) => void;
  onclose?: () => void;
}

/** A response that opens a stream. */
function streamOpened(): Response {
  return new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/**
 * Plays a stream: opens it, sends the frames, then closes it cleanly.
 * @param frames - The frames, as the server writes them.
 */
function serverSends(frames: ReadonlyArray<{ event: string; data: string }>): void {
  fetchEventSourceMock.mockImplementation(async (_url: string, options: LibraryOptions) => {
    await options.onopen?.(streamOpened());
    for (const frame of frames) options.onmessage?.({ ...frame, id: '' });
    options.onclose?.();
  });
}

/**
 * Runs one request and collects what the caller hears.
 * @returns The events and the errors.
 */
async function runPolish(): Promise<{ events: TextStreamEvent[]; errors: unknown[] }> {
  const events: TextStreamEvent[] = [];
  const errors: unknown[] = [];
  await textToolsApi.stream(
    { tool: 'polish', project_id: 'p-1', space_id: 'space-one', selection: 'Hello', document: 'Hello world' },
    { onEvent: (event) => events.push(event), onError: (err) => errors.push(err) },
  );
  return { events, errors };
}

/** The options the library was last handed. */
function lastOptions(): LibraryOptions {
  return (fetchEventSourceMock.mock.calls.at(-1)?.[1] ?? {}) as LibraryOptions;
}

beforeEach(() => {
  fetchEventSourceMock.mockReset();
  fetchEventSourceMock.mockResolvedValue(undefined);
  apiGet.mockReset();
});

describe('the request', () => {
  it('observes acceptance without treating it as the generation terminal', async () => {
    serverSends([{ event: 'accepted', data: JSON.stringify({ runId: 'run-one' }) }, { event: 'text_delta', data: JSON.stringify({ text: 'Hello' }) }, { event: 'done', data: '{}' }]);
    expect(await runPolish()).toEqual({ events: [{ type: 'accepted', runId: 'run-one' }, { type: 'text_delta', text: 'Hello' }, { type: 'done' }], errors: [] });
  });
  it('does not treat acceptance alone as a completed response', async () => {
    serverSends([{ event: 'accepted', data: JSON.stringify({ runId: 'run-one' }) }]);
    const run = await runPolish();
    expect(run.events).toEqual([{ type: 'accepted', runId: 'run-one' }]);
    expect(run.errors).toHaveLength(1);
  });
  it.each([
    [{ tool: 'polish', project_id: 'p-1', space_id: 'space-one', selection: 'Hello', document: 'Hello world' }],
    [{ tool: 'expand', project_id: 'p-1', space_id: 'space-one', selection: 'Hello', document: 'Hello world' }],
    [{ tool: 'shorten', project_id: 'p-1', space_id: 'space-one', selection: 'Hello', document: 'Hello world' }],
    [{ tool: 'translate', project_id: 'p-1', space_id: 'space-one', selection: 'Hello', document: 'Hello world', language: 'ja' }],
    [{ tool: 'rewrite', project_id: 'p-1', space_id: 'space-one', selection: 'Hello', document: 'Hello world', style: 'professional' }],
    [{ tool: 'custom', project_id: 'p-1', space_id: 'space-one', selection: 'Hello', document: 'Hello world', instructions: 'Make it rhyme' }],
  ] as const)('posts %j to the text tool as it is', async (body) => {
    await textToolsApi.stream(body, { onEvent: () => undefined });

    const [url] = fetchEventSourceMock.mock.calls.at(-1) as [string];
    expect(url.endsWith('/mini-tools/text')).toBe(true);
    expect(lastOptions().method).toBe('POST');
    expect(JSON.parse(lastOptions().body ?? 'null')).toEqual(body);
  });

  it('sends no Idempotency-Key: each run is its own, charged on its own', async () => {
    await textToolsApi.stream(
      { tool: 'polish', project_id: 'p-1', space_id: 'space-one', selection: 'Hello', document: 'Hello world' },
      { onEvent: () => undefined },
    );

    const names = Object.keys(lastOptions().headers ?? {}).map((name) => name.toLowerCase());
    expect(names).not.toContain('idempotency-key');
  });

  it('hands the caller\'s signal to the transport, so closing the dialog aborts the fetch', async () => {
    const abort = new AbortController();
    await textToolsApi.stream(
      { tool: 'polish', project_id: 'p-1', space_id: 'space-one', selection: 'Hello', document: 'Hello world' },
      { onEvent: () => undefined, signal: abort.signal },
    );

    expect(lastOptions().signal).toBe(abort.signal);
  });
});

describe('the frames', () => {
  it('reads text_delta as JSON, newlines and all', async () => {
    serverSends([
      { event: 'text_delta', data: JSON.stringify({ text: 'line one\nline two' }) },
      { event: 'text_delta', data: JSON.stringify({ text: '\n\n- item' }) },
      { event: 'done', data: JSON.stringify({ type: 'done', tokens: 12, creditsUsed: '0.1' }) },
    ]);

    const { events, errors } = await runPolish();

    expect(events.slice(0, 2)).toEqual([
      { type: 'text_delta', text: 'line one\nline two' },
      { type: 'text_delta', text: '\n\n- item' },
    ]);
    expect(events[2]).toMatchObject({ type: 'done' });
    expect(events).toHaveLength(3);
    expect(errors).toEqual([]);
  });

  it('passes an error event on with the server\'s message, and reports no second failure when the stream then closes', async () => {
    serverSends([
      { event: 'text_delta', data: JSON.stringify({ text: 'Hel' }) },
      { event: 'error', data: JSON.stringify({ type: 'error', message: 'The model is unavailable.' }) },
    ]);

    const { events, errors } = await runPolish();

    expect(events.at(-1)).toMatchObject({ type: 'error', message: 'The model is unavailable.' });
    expect(errors).toEqual([]);
  });

  it('reads a failure of the payer\'s own key off an error event: the kind, the upstream and why (inner#1953)', async () => {
    serverSends([
      { event: 'error', data: JSON.stringify({ type: 'error', message: 'The text tool failed.', reason: 'account_key_failed', upstream: 'openrouter', keyReason: 'no_balance' }) },
    ]);

    const { events } = await runPolish();

    expect(events.at(-1)).toEqual({
      type: 'error',
      message: 'The text tool failed.',
      keyFailure: { reason: 'account_key_failed', upstream: 'openrouter', keyReason: 'no_balance' },
    });
  });

  it('reads no key failure off an error event whose reason is not one', async () => {
    serverSends([{ event: 'error', data: JSON.stringify({ type: 'error', message: 'x', reason: 'too_long', keyReason: 'nope' }) }]);

    const { events } = await runPolish();

    expect(events.at(-1)).toEqual({ type: 'error', message: 'x' });
  });

  it('reports a stream that closes with neither done nor error as a failure (E14)', async () => {
    serverSends([{ event: 'text_delta', data: JSON.stringify({ text: 'Hel' }) }]);

    const { events, errors } = await runPolish();

    expect(events).toEqual([{ type: 'text_delta', text: 'Hel' }]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
  });

  it('reports an empty stream that just closes as a failure too', async () => {
    serverSends([]);

    const { errors } = await runPolish();

    expect(errors).toHaveLength(1);
  });

  it('reads a frame it does not know as nothing, so the stream closing after it is one failure', async () => {
    serverSends([{ event: 'future_event', data: JSON.stringify({ type: 'future_event' }) }]);

    const { events, errors } = await runPolish();

    expect(events).toEqual([]);
    expect(errors).toHaveLength(1);
  });

  it('reports nothing more after done', async () => {
    serverSends([{ event: 'done', data: JSON.stringify({ type: 'done', tokens: 1, creditsUsed: '0' }) }]);

    const { errors } = await runPolish();

    expect(errors).toEqual([]);
  });
});

describe('the budgets', () => {
  it('reads them from GET /mini-tools/text/config', async () => {
    apiGet.mockResolvedValue({ selectionMaxChars: 4000, contextMaxChars: 20000 });

    const config = await textToolsApi.config();

    expect(apiGet.mock.calls[0]?.[0]).toBe('/mini-tools/text/config');
    expect(config).toEqual({ selectionMaxChars: 4000, contextMaxChars: 20000 });
  });
});

describe('extract (inner#2142 design 5.1, 5.5)', () => {
  const LIN = {
    name: 'Lin Xia',
    scenes: '1, 3',
    fields: { age: '17', gender: 'female', identity: '', look: '', outfit: '', personality: '' },
    suggestions: [],
  };
  const BODY = { tool: 'extract', project_id: 'p-1', kind: 'character', document: '# Scene 1' } as const;

  it('posts the kind and the document', async () => {
    await textToolsApi.stream(BODY, { onEvent: () => undefined });
    expect(JSON.parse(lastOptions().body ?? 'null')).toEqual(BODY);
  });

  it('hands over each item that matches the kind, and drops one that does not', async () => {
    serverSends([
      { event: 'item', data: JSON.stringify({ item: LIN, section: 0 }) },
      { event: 'item', data: JSON.stringify({ item: { ...LIN, fields: { place: 'school' } }, section: 0 }) },
      { event: 'done', data: JSON.stringify({ type: 'done' }) },
    ]);
    const events: TextStreamEvent[] = [];
    const errors: unknown[] = [];
    await textToolsApi.stream(BODY, { onEvent: (event) => events.push(event), onError: (err) => errors.push(err) });
    expect(events).toEqual([{ type: 'item', item: LIN, section: 0 }, { type: 'done' }]);
    expect(errors).toEqual([]);
  });

  it('hands over the section each item came from (design 17.6)', async () => {
    serverSends([
      { event: 'item', data: JSON.stringify({ item: LIN, section: 0 }) },
      { event: 'item', data: JSON.stringify({ item: LIN, section: 2 }) },
      { event: 'done', data: JSON.stringify({ type: 'done' }) },
    ]);
    const events: TextStreamEvent[] = [];
    await textToolsApi.stream(BODY, { onEvent: (event) => events.push(event) });
    expect(events).toEqual([{ type: 'item', item: LIN, section: 0 }, { type: 'item', item: LIN, section: 2 }, { type: 'done' }]);
  });

  it('hands over a shot item for a shot extraction (design 17.2)', async () => {
    const shot = {
      name: 'Shot 1 Lin Xia waits at the gate',
      scenes: '1',
      fields: { shotSize: 'wide', angle: '', movement: 'static', picture: 'Lin Xia at the gate', sound: 'bell', duration: '4s', notes: '' },
      suggestions: [{ field: 'angle', value: 'eye level', basis: 'scene 1' }],
    };
    serverSends([
      { event: 'item', data: JSON.stringify({ item: shot, section: 0 }) },
      { event: 'done', data: JSON.stringify({ type: 'done' }) },
    ]);
    const events: TextStreamEvent[] = [];
    await textToolsApi.stream({ ...BODY, kind: 'shot' as never }, { onEvent: (event) => events.push(event) });
    expect(events).toEqual([{ type: 'item', item: shot, section: 0 }, { type: 'done' }]);
  });
});
