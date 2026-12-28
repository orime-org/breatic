// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** inner#2496: the Agent reads whose key a run uses as it is now, and off the plan the panels hold when it cannot be read. */

import { onlineManager, QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { byokApi } from '@web/data/api/byok';
import { keyPlanKey, readKeyPlan, rereadByok } from '@web/features/byok/byok-query';

const HELD = { payer: 'self', models: {} } as never;
const NEW = { payer: 'admin', models: {} } as never;

afterEach(() => vi.restoreAllMocks());

it('answers with the plan as it is after the keys changed, not the one the panels held', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(keyPlanKey('p'), HELD);
  const read = vi.spyOn(byokApi, 'keyPlan').mockResolvedValue(NEW);
  expect(await readKeyPlan(client, 'p')).toBe(HELD);
  expect(read).not.toHaveBeenCalled();

  await rereadByok(client);
  expect(await readKeyPlan(client, 'p')).toBe(NEW);
});

it.each([true, false])('keeps the plan the panels hold when a new one cannot be read (online: %s)', async (online) => {
  onlineManager.setOnline(online);
  const client = new QueryClient();
  client.setQueryData(keyPlanKey('p'), HELD, { updatedAt: 1 });
  vi.spyOn(byokApi, 'keyPlan').mockRejectedValue(new Error('offline'));
  expect(await readKeyPlan(client, 'p')).toBe(HELD);
});

it('reads the plan when none is held, and answers nothing when it cannot be read', async () => {
  const read = vi.spyOn(byokApi, 'keyPlan').mockResolvedValue(HELD);
  expect(await readKeyPlan(new QueryClient(), 'p')).toBe(HELD);
  read.mockRejectedValue(new Error('offline'));
  expect(await readKeyPlan(new QueryClient(), 'p')).toBeUndefined();
});
