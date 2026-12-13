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
const stale = vi.hoisted(() => ({ checkStaleRelease: vi.fn(async (_reason: unknown) => false) }));
vi.mock('@web/data/deployment/stale-release', () => stale);

import { canvasSpaceDocName } from '@breatic/shared';
import {
  AnnotationRpcUnanswered,
  AnnotationWriteRefused,
  sendAnnotationWrite,
} from '@web/data/yjs/annotation-rpc-client';
import { FakeRpcProvider } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';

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

describe('sendAnnotationWrite: a request shape an older page still sends (inner#2384)', () => {
  it('hands the refusal to the update check, and warns nothing when it offers the update', async () => {
    stale.checkStaleRelease.mockResolvedValueOnce(true);
    const sent = sendAnnotationWrite(DOC, REPLY, 'stale-shape');
    const request = await provider.waitForOnlyRequest();
    provider.answer(request, { ok: false, error: { code: 'INVALID_INPUT', message: 'Malformed annotation request', reason: 'request_shape' } });
    const err: unknown = await sent.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AnnotationWriteRefused);
    expect(stale.checkStaleRelease).toHaveBeenCalledWith('request_shape');
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

