// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * 积分请求打到哪个地址（任务 #11）。
 *
 * 组件那边把这个模块整个换成替身，所以地址是怎么拼出来的只有这里看得见。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@web/data/api/request', () => ({ apiGet: vi.fn() }));

import { apiGet } from '@web/data/api/request';
import { fetchStudioCredits, fetchStudioLedger } from '@web/data/api/credits';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiGet).mockResolvedValue({
    spendable: '0.000000',
    lots: [],
    ledger: { items: [], nextCursor: null },
  });
});

/** The zone this browser is set to, which the server cuts the last 30 days by. */
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

describe('fetchStudioCredits', () => {
  it('按 slug 打到那个 studio 的积分地址', async () => {
    await fetchStudioCredits('acme');
    expect(vi.mocked(apiGet)).toHaveBeenCalledWith('/studio/acme/credits', {
      params: { amountFormat: 'decimal-v1', time_zone: ZONE },
    });
  });

  it('slug 里的特殊字符按 URL 转义，不直接拼进地址', async () => {
    await fetchStudioCredits('a/b');
    expect(vi.mocked(apiGet)).toHaveBeenCalledWith('/studio/a%2Fb/credits', {
      params: { amountFormat: 'decimal-v1', time_zone: ZONE },
    });
  });
});

describe('fetchStudioLedger', () => {
  it('asks for the first page with nothing but the amount format', async () => {
    vi.mocked(apiGet).mockResolvedValue({ items: [], nextCursor: null });
    await fetchStudioLedger('a/b');
    expect(vi.mocked(apiGet)).toHaveBeenCalledWith('/studio/a%2Fb/credits/ledger', { params: { amountFormat: 'decimal-v1' } });
  });

  it('sends the cursor, the Project and the person, together', async () => {
    vi.mocked(apiGet).mockResolvedValue({ items: [], nextCursor: null });
    await fetchStudioLedger('acme', { cursor: 'c1', projectId: 'p1', actorId: 'u1' });
    expect(vi.mocked(apiGet)).toHaveBeenCalledWith('/studio/acme/credits/ledger', {
      params: { amountFormat: 'decimal-v1', cursor: 'c1', project_id: 'p1', actor_id: 'u1' },
    });
  });
});
