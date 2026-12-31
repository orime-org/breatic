// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What goes up for a local Agent (inner#2487): a program may write anything,
 * so every string is one the server can store, and a tool call as large as
 * the document it read goes through storage.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const transfer = vi.hoisted(() => ({ bodyOrTransfer: vi.fn(async (_project: string, body: unknown): Promise<unknown> => body) }));
vi.mock('@web/data/upload/transfer-body', () => transfer);
vi.mock('@web/data/api/request', () => ({ apiPost: vi.fn(async () => ({})), apiPut: vi.fn() }));

import { localAgentApi } from '@web/data/api/local-agent';
import { apiPost } from '@web/data/api/request';

const DIRTY = 'a\u0000b\ud83d';
const CLEAN = 'ab\ufffd';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('what a program wrote', () => {
  it('goes up as text the server can store', async () => {
    await localAgentApi.sendFrames('r1', { seq: 1, chunks: [{ type: 'text-delta', id: 'a', delta: DIRTY }], handled: [] });
    await localAgentApi.finish('r1', { exit: 'failed', reason: 'local_program_failed', said: DIRTY });
    await localAgentApi.callTool({ runId: 'r1', projectId: 'p1' }, 'get_skill', { input: { name: DIRTY } }, new AbortController().signal);
    const bodies = vi.mocked(apiPost).mock.calls.map(([, body]) => JSON.stringify(body));
    expect(bodies).toHaveLength(3);
    for (const body of bodies) expect(body).toContain(CLEAN);
  });
});

describe('a tool call', () => {
  it('is sent as the reference when it went through storage', async () => {
    transfer.bodyOrTransfer.mockResolvedValueOnce({ transfer: 'transfer/k.transfer' });
    const { signal } = new AbortController();
    await localAgentApi.callTool({ runId: 'r1', projectId: 'p1' }, 'propose_canvas_action', { input: {} }, signal);
    expect(transfer.bodyOrTransfer).toHaveBeenCalledWith('p1', { input: {} }, { signal });
    expect(vi.mocked(apiPost).mock.lastCall?.slice(0, 2)).toEqual(['/local-agent/runs/r1/tools/propose_canvas_action', { transfer: 'transfer/k.transfer' }]);
  });
});
