// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiGet } from '@web/data/api/request';
import { fetchProjectCreditUsage, fetchProjectStorage, fetchStudioCreditUsage, fetchStudioStorage } from '@web/data/api/usage';

vi.mock('@web/data/api/request', () => ({ apiGet: vi.fn() }));

/** The zone this browser is set to, which the server cuts the days by. */
const time_zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const CONSUMED = { consumed: '1.000000', bars: [], members: [] };

beforeEach(() => { vi.mocked(apiGet).mockReset(); });

// inner#1045: the server turns away a read that does not name the format of its amounts.
describe('the usage reads', () => {
  it.each([
    ['a studio', () => fetchStudioCreditUsage('a/b', '90d'), '/studio/a%2Fb/usage/credits', '90d', { ...CONSUMED, projects: [], unassigned: '0.000000' }],
    ['a project', () => fetchProjectCreditUsage('p/1', 'all'), '/projects/p%2F1/usage/credits', 'all', CONSUMED],
  ] as const)('asks what %s consumed with the range, the zone and the amount format', async (_name, read, path, range, view) => {
    vi.mocked(apiGet).mockResolvedValue(view);
    await expect(read()).resolves.toEqual(view);
    expect(apiGet).toHaveBeenCalledWith(path, { params: { amountFormat: 'decimal-v1', range, time_zone } });
  });

  it.each([
    ['a studio', () => fetchStudioStorage('a/b'), '/studio/a%2Fb/usage/storage', { studioBytes: 0, accountBytes: 0, limitBytes: null, projects: [], unassignedBytes: 0 }],
    ['a project', () => fetchProjectStorage('p/1'), '/projects/p%2F1/usage/storage', { bytes: 7 }],
  ] as const)('asks what %s stores', async (_name, read, path, view) => {
    vi.mocked(apiGet).mockResolvedValue(view);
    await expect(read()).resolves.toEqual(view);
    expect(apiGet).toHaveBeenCalledWith(path);
  });
});
