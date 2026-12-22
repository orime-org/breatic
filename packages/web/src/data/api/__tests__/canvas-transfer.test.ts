// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Paste and snapshot send what `bodyOrTransfer` hands back (inner#1006 W09):
 * the reference when the body went through a transfer upload, the body itself
 * otherwise. The project the body names is the one the transfer is filed under.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CANVAS_PASTE_MAX_ADDRESSES, canvasPasteSchema, type CanvasPasteAnswer, type CanvasPasteInput } from '@breatic/shared';

const transfer = vi.hoisted(() => ({ bodyOrTransfer: vi.fn() }));
vi.mock('@web/data/upload/transfer-body', () => transfer);
vi.mock('@web/data/api/request', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(async () => ({})),
  apiDelete: vi.fn(),
  runOnceRequest: vi.fn(),
}));

import { apiPost } from '@web/data/api/request';
import { canvasApi } from '@web/data/api/canvas';

const P = '11111111-1111-4111-8111-111111111111';
const REFERENCE = { transfer: 'transfer/k.transfer' };

const PASTE: CanvasPasteInput = {
  project_id: P,
  urls: [],
  pairs: [],
  history: [],
};
const SNAPSHOT = { project_id: P, node_id: '22222222-2222-4222-8222-222222222222', text: 'words' };

describe('paste and snapshot go through bodyOrTransfer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends the reference when the body was transferred', async () => {
    transfer.bodyOrTransfer.mockResolvedValue(REFERENCE);

    await canvasApi.paste(PASTE);
    await canvasApi.snapshotNodeText(SNAPSHOT);

    expect(vi.mocked(apiPost).mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['/canvas/paste', REFERENCE],
      ['/canvas/node-history/snapshot', REFERENCE],
    ]);
    expect(transfer.bodyOrTransfer.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      [P, PASTE],
      [P, SNAPSHOT],
    ]);
  });

  it('sends the original object when bodyOrTransfer returns it', async () => {
    transfer.bodyOrTransfer.mockImplementation(async (_project: string, body: unknown) => body);

    await canvasApi.paste(PASTE);
    await canvasApi.snapshotNodeText(SNAPSHOT);

    expect(transfer.bodyOrTransfer).toHaveBeenCalledTimes(2);
    const [pasteCall, snapshotCall] = vi.mocked(apiPost).mock.calls;
    expect(pasteCall?.[0]).toBe('/canvas/paste');
    expect(pasteCall?.[1]).toBe(PASTE);
    expect(snapshotCall?.[0]).toBe('/canvas/node-history/snapshot');
    expect(snapshotCall?.[1]).toBe(SNAPSHOT);
  });
});

// inner#2467: one node holds up to a hundred results, so a copy of a dozen names more addresses than one request takes.
describe('a paste naming more addresses than one request takes', () => {
  const NODE = '33333333-3333-4333-8333-333333333333';
  const image = (n: number): string => `https://cdn.test/${String(n)}.png`;
  const pair = (n: number): { url: string; cover: string } => ({ url: `https://cdn.test/${String(n)}.mp4`, cover: `https://cdn.test/${String(n)}_cover.png` });
  const MOST = CANVAS_PASTE_MAX_ADDRESSES;

  beforeEach(() => {
    vi.clearAllMocks();
    transfer.bodyOrTransfer.mockImplementation(async (_project: string, body: unknown) => body);
    // Answers as the server does: every address of the request, mapped to a new one.
    vi.mocked(apiPost).mockImplementation(async (_path: string, body?: unknown): Promise<unknown> => {
      const { urls, pairs } = body as CanvasPasteInput;
      const named = [...urls, ...pairs.flatMap((each) => [each.url, each.cover])];
      return { map: Object.fromEntries(named.map((url) => [url, `${url}#new`])), media: Object.fromEntries(named.map((url) => [`${url}#new`, { width: 1 }])) };
    });
  });

  const sent = (): CanvasPasteInput[] => vi.mocked(apiPost).mock.calls.map((call) => call[1] as CanvasPasteInput);

  it('sends exactly the most in one request, untouched', async () => {
    const body: CanvasPasteInput = { project_id: P, urls: Array.from({ length: MOST }, (_, n) => image(n)), pairs: [], history: [] };
    await canvasApi.paste(body);
    expect(sent()).toEqual([body]);
  });

  it('sends the rest in further requests, each valid and each history item beside its address, and answers them as one', async () => {
    const urls = Array.from({ length: MOST * 2 + 1 }, (_, n) => image(n));
    const pairs = Array.from({ length: MOST + 1 }, (_, n) => pair(n));
    const contents = [...urls, ...pairs.map((each) => each.url), pair(MOST).cover];
    const history: CanvasPasteInput['history'] = [
      { node_id: NODE, kind: 'text', content: 'words' },
      ...contents.map((content) => ({ node_id: NODE, kind: 'media' as const, content })),
    ];

    const answer: CanvasPasteAnswer = await canvasApi.paste({ project_id: P, urls: [...urls, pair(0).cover], pairs, history });

    expect(sent()).toHaveLength(3);
    for (const body of sent()) {
      expect(canvasPasteSchema.safeParse(body).success).toBe(true);
      const named = new Set([...body.urls, ...body.pairs.flatMap((each) => [each.url, each.cover])]);
      expect(body.history.filter((item) => item.kind === 'media' && !named.has(item.content))).toEqual([]);
    }
    expect(sent().flatMap((body) => body.history)).toHaveLength(history.length);
    expect(sent().flatMap((body) => body.pairs)).toEqual(pairs);
    expect(sent().flatMap((body) => body.urls)).toEqual(urls);
    const named = [...urls, ...pairs.flatMap((each) => [each.url, each.cover])];
    expect(Object.keys(answer.map).sort()).toEqual([...named].sort());
    expect(Object.keys(answer.media)).toHaveLength(named.length);
  });

  it('stops at the first request refused', async () => {
    vi.mocked(apiPost).mockRejectedValueOnce(new Error('full'));
    await expect(canvasApi.paste({ project_id: P, urls: Array.from({ length: MOST + 1 }, (_, n) => image(n)), pairs: [], history: [] })).rejects.toThrow('full');
    expect(apiPost).toHaveBeenCalledTimes(1);
  });
});
