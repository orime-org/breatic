// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Studio page's one poll (#1580, test spec K-12 to K-26; design §4 and §5.4). The page asks once on mount, then
 * again `nextPollMs` after each answer, with the uploads it is waiting for; it reads the bell or the transfer again
 * only when the answer differs from the one before, and hands every ended upload to its waiter. It also asks about the
 * Projects the Studio's lists show as being copied, and reads those lists again once the answer names one of them as
 * no longer being copied (inner#1706 design 5.4). A hidden tab pauses
 * it, showing the tab again asks at once, and leaving the page stops it. At most one request is out at a time.
 */

import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPYING_POLL_MAX_IDS, UPLOAD_STATUS_MAX_KEYS, type StudioProjectSort, type UploadStatus } from '@breatic/shared';
import { AppQueryClient } from '@web/app/providers/app-query-client';
import type * as StudioPageModule from '@web/data/api/studio-page';

vi.mock('@web/data/api/studio-page', async (importOriginal) => {
  const actual = await importOriginal<typeof StudioPageModule>();
  return { ...actual, studioPageApi: { ...actual.studioPageApi, poll: vi.fn() } };
});

import { studioProjectsListKey } from '@web/data/api/projects';
import { studioPageApi } from '@web/data/api/studio-page';
import { waitForUploadEnding } from '@web/data/upload/upload-status';
import { useStudioPagePoll } from '@web/pages/studio/shell/use-studio-page-poll';

const SLUG = 'acme';

/** One answer of the poll. */
interface Answer {
  notifications: { unread: number; latestAt: string | null };
  transfer: { id: string; status: string; updatedAt: string } | null;
  uploads: UploadStatus[];
  copied: string[];
  nextPollMs: number;
}

/**
 * An answer, with the parts a case varies.
 * @param over - What differs.
 * @returns The answer.
 */
function answerWith(over: Partial<Answer> = {}): Answer {
  return { notifications: { unread: 1, latestAt: '2026-11-22T00:00:00.000Z' }, transfer: null, uploads: [], copied: [], nextPollMs: 2000, ...over };
}

const watchers: (() => void)[] = [];

/**
 * Put a Studio projects list in the cache, as the list's infinite query holds it.
 * @param slug - The Studio.
 * @param pages - Each page's Projects: their ids and whether each is being copied.
 * @param options - Which list, and whether it is on screen.
 * @param options.archived - Whether it is the archived list.
 * @param options.sort - The list's sort.
 * @param options.shown - Whether a component on the page reads it; a list left behind by a sort or language switch is not.
 */
function cacheList(
  slug: string,
  pages: { id: string; copying: boolean }[][],
  { archived = false, sort = 'opened', shown = true }: { archived?: boolean; sort?: StudioProjectSort; shown?: boolean } = {},
): void {
  const queryKey = studioProjectsListKey(slug, { archived, sort, locale: 'en' });
  const data = { pages: pages.map((items) => ({ items, nextCursor: null, total: null })), pageParams: pages.map(() => undefined) };
  client.setQueryData(queryKey, data);
  if (shown) watchers.push(new QueryObserver(client, { queryKey, queryFn: () => data, staleTime: Infinity }).subscribe(() => {}));
}

/**
 * The calls that invalidated the Studio projects lists.
 * @returns How many.
 */
function listInvalidations(): number {
  return invalidate.mock.calls.filter(([filters]) => {
    const predicate = filters?.predicate;
    if (predicate === undefined) return false;
    return predicate({ queryKey: studioProjectsListKey(SLUG, { archived: false, sort: 'opened', locale: 'en' }) } as never);
  }).length;
}

const poll = vi.mocked(studioPageApi.poll);
let client = new AppQueryClient();
let invalidate = vi.spyOn(client, 'invalidateQueries');
let visibility: DocumentVisibilityState = 'visible';

/**
 * Show or hide the tab.
 * @param state - The new visibility.
 */
function setVisibility(state: DocumentVisibilityState): void {
  visibility = state;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/**
 * The hook on a Studio page.
 * @returns The render result.
 */
function mount() {
  return renderHook(() => useStudioPagePoll(SLUG), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

/**
 * Let time pass and every answer that is due settle.
 * @param ms - How long.
 * @returns Once done.
 */
async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/**
 * The calls that invalidated exactly this key.
 * @param queryKey - The key.
 * @returns How many.
 */
function invalidations(queryKey: readonly unknown[]): number {
  return invalidate.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(queryKey)).length;
}

/**
 * Hold one poll's answer until the test gives it.
 * @returns The promise and its two ends.
 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (err: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
  poll.mockReset();
  poll.mockResolvedValue(answerWith());
  client = new AppQueryClient();
  invalidate = vi.spyOn(client, 'invalidateQueries');
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => visibility === 'hidden' });
});

afterEach(() => {
  for (const stop of watchers.splice(0)) stop();
  vi.useRealTimers();
});

describe('a pane whose first read is still out', () => {
  it.each([
    ['the bell', ['notifications', 'unread', 'u-1']],
    ['the transfer', ['studio-transfer', 'live', SLUG]],
  ])('is read once more after the first answer: %s', async (_name, queryKey) => {
    const answers: ((value: string) => void)[] = [];
    const observer = new QueryObserver(client, { queryKey, queryFn: () => new Promise<string>((resolve) => { answers.push(resolve); }) });
    watchers.push(observer.subscribe(() => {}));
    const view = mount();
    await pass(0);
    answers[0]!('before');
    await pass(0);
    answers[1]!('after');
    await pass(0);
    expect(observer.getCurrentResult().data).toBe('after');
    view.unmount();
  });
});

describe('the pace', () => {
  it('asks once on mount, and reads the bell and the transfer once against the first answer, its baseline', async () => {
    // The panes read at mount on their own, and nothing orders those reads before the poll's: one read again after
    // the baseline shows nothing older than it, so a change between the two is never lost.
    const view = mount();
    await pass(0);
    expect(poll).toHaveBeenCalledTimes(1);
    expect(invalidations(['notifications', 'unread'])).toBe(1);
    expect(invalidations(['studio-transfer', 'live', SLUG])).toBe(1);
    await pass(2000);
    expect(invalidations(['notifications', 'unread'])).toBe(1);
    expect(invalidations(['studio-transfer', 'live', SLUG])).toBe(1);
    view.unmount();
  });

  it('K-12 schedules the next request the interval the answer named, not a number of its own', async () => {
    poll.mockResolvedValue(answerWith({ nextPollMs: 5000 }));
    const view = mount();
    await pass(0);
    await pass(4999);
    expect(poll).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(poll).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('K-16 sends one request each time the interval comes round', async () => {
    const view = mount();
    await pass(0);
    await pass(2000);
    await pass(2000);
    expect(poll).toHaveBeenCalledTimes(3);
    view.unmount();
  });

  it('K-26 keeps at most one request out while an answer is slow', async () => {
    const slow = deferred<Answer>();
    const view = mount();
    await pass(0);
    poll.mockReturnValueOnce(slow.promise);
    await pass(2000);
    expect(poll).toHaveBeenCalledTimes(2);
    await pass(20_000);
    expect(poll).toHaveBeenCalledTimes(2);
    slow.resolve(answerWith());
    await pass(0);
    await pass(2000);
    expect(poll).toHaveBeenCalledTimes(3);
    view.unmount();
  });

  it('K-20 tries again the last named interval after a request fails', async () => {
    poll.mockResolvedValueOnce(answerWith({ nextPollMs: 3000 }));
    const view = mount();
    await pass(0);
    poll.mockRejectedValueOnce(new Error('network'));
    await pass(3000);
    expect(poll).toHaveBeenCalledTimes(2);
    await pass(2999);
    expect(poll).toHaveBeenCalledTimes(2);
    await pass(1);
    expect(poll).toHaveBeenCalledTimes(3);
    view.unmount();
  });
});

describe('what an answer reads again', () => {
  it('K-13 reads the bell again only when its count or newest time changed', async () => {
    poll
      .mockResolvedValueOnce(answerWith())
      .mockResolvedValueOnce(answerWith())
      .mockResolvedValueOnce(answerWith({ notifications: { unread: 2, latestAt: '2026-11-22T00:00:00.000Z' } }))
      .mockResolvedValueOnce(answerWith({ notifications: { unread: 2, latestAt: '2026-11-22T00:01:00.000Z' } }));
    const view = mount();
    await pass(0);
    await pass(2000);
    expect(invalidations(['notifications', 'unread'])).toBe(1);
    await pass(2000);
    expect(invalidations(['notifications', 'unread'])).toBe(2);
    await pass(2000);
    expect(invalidations(['notifications', 'unread'])).toBe(3);
    view.unmount();
  });

  it('K-14 reads the Studio\'s transfer again only when it changed', async () => {
    const offer = { id: 't-1', status: 'pending', updatedAt: '2026-11-22T00:00:00.000Z' };
    poll
      .mockResolvedValueOnce(answerWith())
      .mockResolvedValueOnce(answerWith())
      .mockResolvedValueOnce(answerWith({ transfer: offer }))
      .mockResolvedValueOnce(answerWith({ transfer: offer }));
    const view = mount();
    await pass(0);
    await pass(2000);
    expect(invalidations(['studio-transfer', 'live', SLUG])).toBe(1);
    await pass(2000);
    expect(invalidations(['studio-transfer', 'live', SLUG])).toBe(2);
    await pass(2000);
    expect(invalidations(['studio-transfer', 'live', SLUG])).toBe(2);
    view.unmount();
  });

  it('K-15 asks about exactly the uploads waiting, none when none wait, and hands each ending to its waiter', async () => {
    const view = mount();
    await pass(0);
    expect(poll.mock.calls[0]![1] ?? []).toEqual([]);
    const a = waitForUploadEnding('covers/a.png');
    const b = waitForUploadEnding('covers/b.png');
    const ended: UploadStatus = {
      key: 'covers/a.png', state: 'completed',
      result: { assetId: 'asset-a', fileUrl: 'https://assets.example.test/a.png', kind: 'image', width: 64, height: 48,
        coverUrl: null, durationSeconds: null, mimeType: 'image/png', sizeBytes: 1024 },
    };
    poll.mockResolvedValueOnce(answerWith({ uploads: [ended, { key: 'covers/b.png', state: 'finishing' }] }));
    await pass(2000);
    expect([...(poll.mock.calls[1]![1] as string[])].sort()).toEqual(['covers/a.png', 'covers/b.png']);
    await expect(a).resolves.toEqual(ended);
    poll.mockResolvedValueOnce(answerWith({ uploads: [{ key: 'covers/b.png', state: 'failed', reason: 'empty' }] }));
    await pass(2000);
    expect(poll.mock.calls[2]![1]).toEqual(['covers/b.png']);
    await expect(b).resolves.toEqual({ key: 'covers/b.png', state: 'failed', reason: 'empty' });
    view.unmount();
  });
});

describe('while running', () => {
  it('K-17 pauses when the tab is hidden', async () => {
    const view = mount();
    await pass(0);
    setVisibility('hidden');
    await pass(60_000);
    expect(poll).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('K-18 changes nothing when the tab is shown again while it runs', async () => {
    const view = mount();
    await pass(0);
    setVisibility('visible');
    await pass(0);
    expect(poll).toHaveBeenCalledTimes(1);
    await pass(2000);
    expect(poll).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('K-19 stops when the page goes, and an answer still on its way changes nothing', async () => {
    const late = deferred<Answer>();
    const view = mount();
    await pass(0);
    const firstAnswer = invalidate.mock.calls.length;
    poll.mockReturnValueOnce(late.promise);
    await pass(2000);
    view.unmount();
    late.resolve(answerWith({ notifications: { unread: 9, latestAt: '2026-11-22T00:09:00.000Z' } }));
    await pass(60_000);
    expect(poll).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledTimes(firstAnswer);
  });
});

describe('while paused', () => {
  it('K-21 and K-22 sends nothing however long, and another hide changes nothing', async () => {
    const view = mount();
    await pass(0);
    setVisibility('hidden');
    await pass(10 * 60_000);
    setVisibility('hidden');
    await pass(10 * 60_000);
    expect(poll).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('K-23 asks at once when the tab is shown, then runs again', async () => {
    const view = mount();
    await pass(0);
    setVisibility('hidden');
    await pass(60_000);
    setVisibility('visible');
    await pass(0);
    expect(poll).toHaveBeenCalledTimes(2);
    await pass(2000);
    expect(poll).toHaveBeenCalledTimes(3);
    view.unmount();
  });

  it('K-24 stops when the page goes', async () => {
    const view = mount();
    await pass(0);
    setVisibility('hidden');
    view.unmount();
    setVisibility('visible');
    await pass(60_000);
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it('K-25 ignores an answer that comes back after the tab was hidden, and starts nothing from it', async () => {
    const late = deferred<Answer>();
    const view = mount();
    await pass(0);
    const firstAnswer = invalidate.mock.calls.length;
    poll.mockReturnValueOnce(late.promise);
    await pass(2000);
    setVisibility('hidden');
    late.resolve(answerWith({ notifications: { unread: 9, latestAt: '2026-11-22T00:09:00.000Z' } }));
    await pass(60_000);
    expect(invalidate).toHaveBeenCalledTimes(firstAnswer);
    expect(poll).toHaveBeenCalledTimes(2);
    view.unmount();
  });
});

describe('many uploads waiting', () => {
  it('asks about at most the request limit at once, and every waiting key in turn', async () => {
    const keys = Array.from({ length: UPLOAD_STATUS_MAX_KEYS + 50 }, (_, i) => `uploads/many-${i}.png`);
    const page = new AbortController();
    for (const key of keys) void waitForUploadEnding(key, page.signal).catch(() => undefined);
    const view = mount();
    await pass(0);
    await pass(2000);
    const asked = poll.mock.calls.map(([, sent]) => sent as string[]);
    expect(asked).toHaveLength(2);
    for (const sent of asked) expect(sent.length).toBeLessThanOrEqual(UPLOAD_STATUS_MAX_KEYS);
    expect(new Set(asked.flat())).toEqual(new Set(keys));
    view.unmount();
    page.abort();
  });
});

describe('switching Studios', () => {
  it('keeps the bell baseline across the switch, and reads the new Studio\'s transfer once', async () => {
    poll.mockResolvedValueOnce(answerWith({ notifications: { unread: 1, latestAt: '2026-11-22T00:00:00.000Z' } }));
    poll.mockResolvedValue(answerWith({ notifications: { unread: 2, latestAt: '2026-11-22T00:00:01.000Z' } }));
    const view = renderHook(({ slug }: { slug: string | null }) => useStudioPagePoll(slug), {
      initialProps: { slug: 'a' },
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await pass(0);
    view.rerender({ slug: 'b' });
    await pass(0);
    expect(poll).toHaveBeenCalledTimes(2);
    expect(invalidations(['notifications', 'unread'])).toBe(2);
    expect(invalidations(['studio-transfer', 'live', 'a'])).toBe(1);
    expect(invalidations(['studio-transfer', 'live', 'b'])).toBe(1);
    view.unmount();
  });
});

describe('the copies the page waits for', () => {
  it('asks about every Project the Studio\'s lists show as being copied, and only those', async () => {
    cacheList(SLUG, [[{ id: 'c1', copying: true }, { id: 'p1', copying: false }], [{ id: 'c2', copying: true }]]);
    cacheList('other', [[{ id: 'c9', copying: true }]]);
    const view = mount();
    await pass(0);
    expect([...(poll.mock.calls[0]![2] as string[])].sort()).toEqual(['c1', 'c2']);
    view.unmount();
  });

  it('asks about no copy on the Recent page', async () => {
    cacheList(SLUG, [[{ id: 'c1', copying: true }]]);
    const view = renderHook(() => useStudioPagePoll(null), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await pass(0);
    expect(poll.mock.calls[0]![2] ?? []).toEqual([]);
    view.unmount();
  });

  it('reads the Studio\'s lists again once a copy is no longer being copied, and not before', async () => {
    cacheList(SLUG, [[{ id: 'c1', copying: true }]]);
    poll.mockResolvedValueOnce(answerWith()).mockResolvedValue(answerWith({ copied: ['c1'] }));
    const view = mount();
    await pass(0);
    expect(listInvalidations()).toBe(0);
    await pass(2000);
    expect(listInvalidations()).toBe(1);
    view.unmount();
  });

  it('joins the list reread already running when a later answer names the same copy again', async () => {
    const queryKey = studioProjectsListKey(SLUG, { archived: false, sort: 'opened', locale: 'en' });
    client.setQueryData(queryKey, { pages: [{ items: [{ id: 'c1', copying: true }], nextCursor: null, total: null }], pageParams: [undefined] });
    // A long list rereads every loaded page in turn, which can take longer than one poll interval.
    const reread = vi.fn(() => new Promise<never>(() => {}));
    watchers.push(new QueryObserver(client, { queryKey, queryFn: reread, staleTime: Infinity }).subscribe(() => {}));
    poll.mockResolvedValue(answerWith({ copied: ['c1'] }));
    const view = mount();
    await pass(0);
    await pass(2000);
    await pass(2000);
    expect(poll).toHaveBeenCalledTimes(3);
    expect(reread).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('asks about at most the request limit at once', async () => {
    const ids = Array.from({ length: COPYING_POLL_MAX_IDS + 10 }, (_, i) => `c-${i}`);
    cacheList(SLUG, [ids.map((id) => ({ id, copying: true }))]);
    const view = mount();
    await pass(0);
    expect(poll.mock.calls[0]![2]).toEqual(ids.slice(0, COPYING_POLL_MAX_IDS));
    view.unmount();
  });

  it('asks only about the lists on screen, so a list left behind by a sort or language switch adds nothing', async () => {
    cacheList(SLUG, [[{ id: 'c1', copying: true }]]);
    cacheList(SLUG, [[{ id: 'c2', copying: true }]], { sort: 'edited', shown: false });
    const view = mount();
    await pass(0);
    expect(poll.mock.calls[0]![2]).toEqual(['c1']);
    view.unmount();
  });
});
