// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** inner#2496: the Agent reads whose key a run uses off the plan the panels already hold, stale or not. */

import { QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { byokApi } from '@web/data/api/byok';
import { keyPlanKey, readKeyPlan } from '@web/features/byok/byok-query';

const HELD = { payer: 'self', models: {} } as never;

afterEach(() => vi.restoreAllMocks());

it('answers with the plan the panels hold while a new one is read, and keeps it when that read fails', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 0 } } });
  client.setQueryData(keyPlanKey('p'), HELD, { updatedAt: 1 });
  const read = vi.spyOn(byokApi, 'keyPlan').mockRejectedValue(new Error('offline'));

  expect(await readKeyPlan(client, 'p')).toBe(HELD);
  expect(read).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));
  expect(await readKeyPlan(client, 'p')).toBe(HELD);
});

it('reads the plan when none is held, and answers nothing when it cannot be read', async () => {
  const read = vi.spyOn(byokApi, 'keyPlan').mockResolvedValue(HELD);
  expect(await readKeyPlan(new QueryClient(), 'p')).toBe(HELD);
  read.mockRejectedValue(new Error('offline'));
  expect(await readKeyPlan(new QueryClient(), 'p')).toBeUndefined();
});
