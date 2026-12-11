// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Sending one annotation write under a request id the sender keeps (inner#2291 design 4.7 and 7.1): the send queue
 * resends a write that got no answer under its first id, so collab runs it once, and takes collab's "still running"
 * answer as no answer yet rather than as a refusal.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const connection = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
}));
const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast }));

import { canvasSpaceDocName, idempotencyRetryDeadline } from '@breatic/shared';
import {
  AnnotationResend,
  AnnotationRpcUnanswered,
  AnnotationWriteRefused,
  sendAnnotationWrite,
  trySendAnnotationWrite,
} from '@web/data/yjs/annotation-rpc-client';
import { FakeRpcProvider, type RpcAnswer } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';

const DOC = canvasSpaceDocName('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
const REPLY = { type: 'annotation:sticky:reply', payload: { nodeId: 'n1', body: 'agreed' } } as const;

let provider: FakeRpcProvider;

beforeEach(() => {
  provider = new FakeRpcProvider();
  connection.provider = provider;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('sendAnnotationWrite under a kept request id', () => {
  it('sends the write under the id it is given and takes the answer to that id', async () => {
    const sent = sendAnnotationWrite(DOC, REPLY, 'kept-id-1');
    const request = await provider.waitForOnlyRequest();
    expect(request.id).toBe('kept-id-1');
    provider.answer(request, { ok: true });
    await expect(sent).resolves.toBeUndefined();
  });

  it('takes a still-running answer as no answer yet: unanswered, not refused, and no warning', async () => {
    const sent = sendAnnotationWrite(DOC, REPLY, 'kept-id-2');
    const request = await provider.waitForOnlyRequest();
    provider.answer(request, { ok: false, error: { code: 'IN_PROGRESS', message: 'Still running' } });
    const err: unknown = await sent.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AnnotationRpcUnanswered);
    expect(err).not.toBeInstanceOf(AnnotationWriteRefused);
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

// inner#2291 design 4.7 (user 2026-12-10, revised in review round 3): only the answers collab never stores under the
// request id leave the outcome unknown: IN_PROGRESS (the run is still going) and BUSY (refused by the rate limit before
// the run-once claim). Every other answer is final, INTERNAL included, because collab's runOnce stores execute()'s
// INTERNAL under the id and replays it to a resend, as task-actions-in-flight's resendWait treats
// `Idempotency-Status: done` as final.
describe('sendAnnotationWrite: which answers are a refusal for good', () => {
  it.each(['IN_PROGRESS', 'BUSY'])('takes %s as no answer: unanswered, not refused, and no toast', async (code) => {
    const sent = sendAnnotationWrite(DOC, REPLY, `kept-${code}`);
    const request = await provider.waitForOnlyRequest();
    provider.answer(request, { ok: false, error: { code, message: 'later' } });
    const err: unknown = await sent.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AnnotationRpcUnanswered);
    expect(err).not.toBeInstanceOf(AnnotationWriteRefused);
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each(['INTERNAL', 'FORBIDDEN', 'NOT_FOUND', 'INVALID_INPUT', 'CONFLICT'])('takes %s as a refusal, with its warning', async (code) => {
    const sent = sendAnnotationWrite(DOC, REPLY, `refused-${code}`);
    const request = await provider.waitForOnlyRequest();
    provider.answer(request, { ok: false, error: { code, message: 'no' } });
    const err: unknown = await sent.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AnnotationWriteRefused);
    expect((err as AnnotationWriteRefused).code).toBe(code);
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });
});

// inner#2291 design 4.7: no answer does not mean not written, so a box the user presses again sends the same write
// under its first id, which collab runs once; what collab answered for good, or has forgotten, is a new request.
describe('sendAnnotationWrite with an AnnotationResend', () => {
  /** How long a write waits for its answer. */
  const ANSWER_TIMEOUT_MS = 30_000;

  /**
   * Send a reply through a resend, not waiting for its answer.
   * @param resend - What keeps its request id.
   * @param body - What the reply says.
   * @returns What the send came to, a failure as its error.
   */
  function send(resend: AnnotationResend, body: string = REPLY.payload.body): Promise<unknown> {
    // A write of its own each time, as a second press builds one.
    return sendAnnotationWrite(DOC, { type: REPLY.type, payload: { nodeId: 'n1', body } }, resend).catch((err: unknown) => err);
  }

  /**
   * The id each request sent so far went out under.
   * @returns The ids, in order.
   */
  function ids(): string[] {
    return provider.annotationRequests().map((request) => request.id);
  }

  /**
   * Send a reply and have collab answer it.
   * @param resend - What keeps its request id.
   * @param answer - What collab says.
   */
  async function sendAnswered(resend: AnnotationResend, answer: RpcAnswer): Promise<void> {
    const sent = send(resend);
    provider.answer(provider.annotationRequests().at(-1)!, answer);
    await sent;
  }

  it('keeps the id after a wait that got no answer', async () => {
    vi.useFakeTimers();
    const resend = new AnnotationResend();
    const sent = send(resend);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    expect(await sent).toBeInstanceOf(AnnotationRpcUnanswered);
    void send(resend);
    expect(ids()).toHaveLength(2);
    expect(ids()[1]).toBe(ids()[0]);
  });

  it('keeps the id through a press made with no connection', async () => {
    vi.useFakeTimers();
    const resend = new AnnotationResend();
    const sent = send(resend);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    await sent;
    connection.provider = null;
    expect(await send(resend)).toBeInstanceOf(AnnotationRpcUnanswered);
    connection.provider = provider;
    void send(resend);
    expect(ids()).toHaveLength(2);
    expect(ids()[1]).toBe(ids()[0]);
  });

  it.each(['IN_PROGRESS', 'BUSY'])('keeps the id after %s', async (code) => {
    const resend = new AnnotationResend();
    await sendAnswered(resend, { ok: false, error: { code, message: 'later' } });
    void send(resend);
    expect(ids()).toHaveLength(2);
    expect(ids()[1]).toBe(ids()[0]);
  });

  it.each<[string, RpcAnswer]>([
    ['a refusal', { ok: false, error: { code: 'FORBIDDEN', message: 'no' } }],
    ['a success', { ok: true }],
  ])('takes a new id after %s', async (_what, answer) => {
    const resend = new AnnotationResend();
    await sendAnswered(resend, answer);
    void send(resend);
    expect(ids()).toHaveLength(2);
    expect(ids()[1]).not.toBe(ids()[0]);
  });

  it('takes a new id when what is sent has changed', async () => {
    const resend = new AnnotationResend();
    await sendAnswered(resend, { ok: false, error: { code: 'BUSY', message: 'later' } });
    void send(resend, 'agreed, slower');
    expect(ids()).toHaveLength(2);
    expect(ids()[1]).not.toBe(ids()[0]);
  });

  it('keeps the id until collab would forget it, counted from the first press, and takes a new one from then on', async () => {
    vi.useFakeTimers();
    const resend = new AnnotationResend();
    const deadline = idempotencyRetryDeadline('annotation', Date.now());
    const first = send(resend);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    await first;
    vi.setSystemTime(deadline - 1);
    const second = send(resend);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    await second;
    void send(resend);
    expect(ids()).toHaveLength(3);
    expect(ids()[1]).toBe(ids()[0]);
    expect(ids()[2]).not.toBe(ids()[0]);
  });
});

describe('trySendAnnotationWrite under a kept request id', () => {
  it('sends the write under the id it is given', async () => {
    const sent = trySendAnnotationWrite(DOC, REPLY, 'kept-id-3');
    const request = await provider.waitForOnlyRequest();
    provider.answer(request, { ok: true });
    await sent;
    expect(request.id).toBe('kept-id-3');
  });

  it('sends again under the same id through an AnnotationResend', async () => {
    const resend = new AnnotationResend();
    const sent = trySendAnnotationWrite(DOC, REPLY, resend);
    provider.answer(await provider.waitForOnlyRequest(), { ok: false, error: { code: 'BUSY', message: 'later' } });
    expect(await sent).toBeNull();
    void trySendAnnotationWrite(DOC, REPLY, resend);
    const [first, second] = provider.annotationRequests();
    expect(second!.id).toBe(first!.id);
  });
});
