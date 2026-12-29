// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** inner#2496: the Agent reads whose key a run uses as it is now, and off the plan the panels hold when it cannot be read. */

import { onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { byokApi } from '@web/data/api/byok';
import { keyPlanKey, readKeyPlan, rereadByok } from '@web/features/byok/byok-query';

const HELD = { payer: 'self', models: {} } as never;
const NEW = { payer: 'admin', models: {} } as never;

/**
 * A client that retries a failed read, as the app's does.
 * @returns The client.
 */
const retrying = (): QueryClient => new QueryClient({ defaultOptions: { queries: { retry: 3 } } });

afterEach(() => vi.restoreAllMocks());

it('answers with the plan as it is after the keys changed, not the one the panels held', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(keyPlanKey('p'), HELD);
  const read = vi.spyOn(byokApi, 'keyPlan').mockResolvedValue(NEW);
  expect(await readKeyPlan(client, 'p')).toBe(HELD);
  expect(read).not.toHaveBeenCalled();

  await rereadByok(client);
  expect(await readKeyPlan(client, 'p')).toBe(NEW);
  expect(client.getQueryData(keyPlanKey('p'))).toEqual(NEW);
});

it.each([true, false])('keeps the plan the panels hold when a new one cannot be read (online: %s)', async (online) => {
  onlineManager.setOnline(online);
  const client = retrying();
  client.setQueryData(keyPlanKey('p'), HELD, { updatedAt: 1 });
  vi.spyOn(byokApi, 'keyPlan').mockRejectedValue(new Error('offline'));
  expect(await readKeyPlan(client, 'p')).toBe(HELD);
});

it('reads the plan when none is held, and answers nothing when it cannot be read', async () => {
  const read = vi.spyOn(byokApi, 'keyPlan').mockResolvedValue(HELD);
  expect(await readKeyPlan(new QueryClient(), 'p')).toBe(HELD);
  read.mockRejectedValue(new Error('offline'));
  expect(await readKeyPlan(retrying(), 'p')).toBeUndefined();
});

it.each([true, false])('does not wait for the read an open panel is still trying (online: %s)', async (online) => {
  onlineManager.setOnline(online);
  const client = retrying();
  client.setQueryData(keyPlanKey('p'), HELD, { updatedAt: 1 });
  const read = vi.spyOn(byokApi, 'keyPlan').mockRejectedValue(new Error('down'));
  onTestFinished(new QueryObserver(client, { queryKey: keyPlanKey('p'), queryFn: () => byokApi.keyPlan('p') }).subscribe(() => undefined));
  await vi.waitFor(() => expect(online ? read.mock.calls.length === 1 : client.getQueryState(keyPlanKey('p'))?.fetchStatus === 'paused').toBe(true));
  const settled = vi.fn();
  void readKeyPlan(client, 'p').then(settled);
  await vi.waitFor(() => expect(settled).toHaveBeenCalledWith(HELD), { timeout: 500 });
});

it('leaves an open panel its own read, which still brings the plan once the server answers', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: 3, retryDelay: 50 } } });
  const read = vi.spyOn(byokApi, 'keyPlan').mockRejectedValue(new Error('down'));
  onTestFinished(new QueryObserver(client, { queryKey: keyPlanKey('p'), queryFn: () => byokApi.keyPlan('p') }).subscribe(() => undefined));
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(await readKeyPlan(client, 'p')).toBeUndefined();
  read.mockResolvedValue(NEW);
  await vi.waitFor(() => expect(client.getQueryData(keyPlanKey('p'))).toBe(NEW), { timeout: 500 });
});
