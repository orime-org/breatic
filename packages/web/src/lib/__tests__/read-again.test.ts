// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readAgain } from '@web/lib/read-again';

const KEY = ['project', 'p1', 'credits'];
const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

/**
 * A query on screen whose reads the test answers one by one.
 * @returns The client, its reads and what is shown.
 */
function onScreen(): { client: QueryClient; answers: ((value: string) => void)[]; shown: () => unknown } {
  const client = new QueryClient();
  const answers: ((value: string) => void)[] = [];
  const queryFn = vi.fn(() => new Promise<string>((resolve) => { answers.push(resolve); }));
  const observer = new QueryObserver(client, { queryKey: [...KEY, 'usage'], queryFn });
  stops.push(observer.subscribe(() => {}));
  return { client, answers, shown: () => observer.getCurrentResult().data };
}

describe('reading again on a signal', () => {
  it('reads once more when the first read was still out, and whoever waited for that read still gets it', async () => {
    const { client, answers, shown } = onScreen();
    const waiting = client.ensureQueryData({ queryKey: [...KEY, 'usage'], queryFn: () => Promise.resolve('unused') });
    readAgain(client, KEY);
    answers[0]!('before the change');
    await expect(waiting).resolves.toBe('before the change');
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!('after it');
    await vi.waitFor(() => expect(shown()).toBe('after it'));
    expect(answers).toHaveLength(2);
  });

  it('reads once more when that first read fails', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryFn = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('down')).mockResolvedValue('after it');
    const observer = new QueryObserver(client, { queryKey: KEY, queryFn });
    stops.push(observer.subscribe(() => {}));
    readAgain(client, KEY);
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe('after it'));
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('reads once what was already read', async () => {
    const { client, answers, shown } = onScreen();
    answers[0]!('before');
    await vi.waitFor(() => expect(shown()).toBe('before'));
    readAgain(client, KEY);
    expect(answers).toHaveLength(2);
    answers[1]!('after');
    await vi.waitFor(() => expect(shown()).toBe('after'));
    expect(answers).toHaveLength(2);
  });
});
