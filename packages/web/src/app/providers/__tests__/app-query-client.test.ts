// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { InfiniteQueryObserver, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppQueryClient } from '@web/app/providers/app-query-client';
import { queryClient } from '@web/app/providers/QueryClientProvider';

const KEY = ['project', 'p1', 'credits'];
const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

/**
 * A query on screen whose reads the test answers one by one.
 * @returns The client, its reads and what is shown.
 */
function onScreen(): { client: AppQueryClient; answers: ((value: string) => void)[]; shown: () => unknown } {
  const client = new AppQueryClient();
  const answers: ((value: string) => void)[] = [];
  const queryFn = (): Promise<string> => new Promise((resolve) => { answers.push(resolve); });
  const observer = new QueryObserver(client, { queryKey: [...KEY, 'usage'], queryFn });
  stops.push(observer.subscribe(() => {}));
  return { client, answers, shown: () => observer.getCurrentResult().data };
}

/** Let everything that is due settle. */
const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 5); });

it('is the client the app runs on', () => {
  expect(queryClient).toBeInstanceOf(AppQueryClient);
});

describe('invalidating while a read is out', () => {
  it('reads once more after a first read, however many changes came during it, and whoever waited for that read still gets it', async () => {
    const { client, answers, shown } = onScreen();
    const waiting = client.ensureQueryData({ queryKey: [...KEY, 'usage'], queryFn: () => Promise.resolve('unused') });
    for (let change = 0; change < 3; change += 1) void client.invalidateQueries({ queryKey: KEY });
    answers[0]!('before the change');
    await expect(waiting).resolves.toBe('before the change');
    await settle();
    expect(answers).toHaveLength(2);
    answers[1]!('after it');
    await settle();
    expect(shown()).toBe('after it');
    expect(answers).toHaveLength(2);
  });

  it('reads once more when that first read fails', async () => {
    const client = new AppQueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryFn = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('down')).mockResolvedValue('after it');
    const observer = new QueryObserver(client, { queryKey: KEY, queryFn });
    stops.push(observer.subscribe(() => {}));
    void client.invalidateQueries({ queryKey: KEY });
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe('after it'));
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('replaces a re-read at once, and reads no more after it', async () => {
    const { client, answers, shown } = onScreen();
    answers[0]!('before');
    await settle();
    void client.invalidateQueries({ queryKey: KEY });
    void client.invalidateQueries({ queryKey: KEY });
    expect(answers).toHaveLength(3);
    answers[2]!('after');
    await settle();
    expect(shown()).toBe('after');
    expect(answers).toHaveLength(3);
  });

  it('has a list closed during its re-read read again when it opens', async () => {
    const client = new AppQueryClient();
    const answers: ((value: string) => void)[] = [];
    const options = (enabled: boolean) => ({
      queryKey: KEY, enabled, staleTime: 30_000, initialPageParam: '', getNextPageParam: () => null,
      queryFn: (): Promise<string> => new Promise((resolve) => { answers.push(resolve); }),
    });
    const observer = new InfiniteQueryObserver(client, options(true));
    stops.push(observer.subscribe(() => {}));
    answers[0]!('one row');
    await settle();
    void observer.refetch();
    await settle();
    observer.setOptions(options(false));
    void client.invalidateQueries({ queryKey: KEY });
    answers[1]!('one row');
    await settle();
    expect(answers).toHaveLength(2);
    observer.setOptions(options(true));
    await settle();
    answers[2]!('two rows');
    await settle();
    expect(observer.getCurrentResult().data?.pages).toEqual(['two rows']);
  });

  it('leaves a read alone for a caller that joins it', async () => {
    const { client, answers } = onScreen();
    void client.invalidateQueries({ queryKey: KEY }, { cancelRefetch: false });
    answers[0]!('joined');
    await settle();
    expect(answers).toHaveLength(1);
  });

  it('leaves other queries alone', async () => {
    const { client, answers } = onScreen();
    void client.invalidateQueries({ queryKey: ['notifications'] });
    answers[0]!('its own');
    await settle();
    expect(answers).toHaveLength(1);
  });

  it('reads only the query whose read was out once more, not everything under its key', async () => {
    const { client, answers } = onScreen();
    answers[0]!('usage');
    await settle();
    const parent = new QueryObserver(client, { queryKey: KEY, queryFn: () => new Promise<string>((resolve) => { answers.push(resolve); }) });
    stops.push(parent.subscribe(() => {}));
    void client.invalidateQueries({ queryKey: KEY });
    answers[2]!('usage');
    await settle();
    answers[1]!('parent');
    await settle();
    expect(answers).toHaveLength(4);
  });

  it('starts no read for a caller that asks only to mark', async () => {
    const { client, answers } = onScreen();
    void client.invalidateQueries({ queryKey: KEY, refetchType: 'none' });
    answers[0]!('its own');
    await settle();
    expect(answers).toHaveLength(1);
  });
});
