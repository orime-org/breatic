// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiGet } from '@web/data/api/request';
import { fetchProjectUsage, fetchStudioUsage } from '@web/data/api/usage';

vi.mock('@web/data/api/request', () => ({ apiGet: vi.fn() }));

const credits = { consumed: '1.000000', bars: [] };
/** The zone this browser is set to, which the server cuts the days by. */
const time_zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

beforeEach(() => { vi.mocked(apiGet).mockReset(); });

// inner#1045: the server turns away a read that does not name the format of its amounts.
describe('the usage reads', () => {
  it('asks for a studio by its slug, with the range, the zone and the amount format', async () => {
    const view = { storage: { studioBytes: 0, accountBytes: 0, limitBytes: null }, credits, projects: [], unassigned: { storageBytes: 0, consumed: '0.000000' }, members: [] };
    vi.mocked(apiGet).mockResolvedValue(view);
    await expect(fetchStudioUsage('a/b', '90d')).resolves.toEqual(view);
    expect(apiGet).toHaveBeenCalledWith('/studio/a%2Fb/usage', { params: { amountFormat: 'decimal-v1', range: '90d', time_zone } });
  });

  it('asks for a project the same way', async () => {
    const view = { storageBytes: 0, credits, members: [] };
    vi.mocked(apiGet).mockResolvedValue(view);
    await expect(fetchProjectUsage('p/1', 'all')).resolves.toEqual(view);
    expect(apiGet).toHaveBeenCalledWith('/projects/p%2F1/usage', { params: { amountFormat: 'decimal-v1', range: 'all', time_zone } });
  });
});
