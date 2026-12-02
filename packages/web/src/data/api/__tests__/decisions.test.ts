// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/data/api/request', () => ({
  apiGet: vi.fn(), apiPost: vi.fn(), apiPatch: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn(), runOnceRequest: vi.fn(),
}));

import { apiGet, apiPost } from '@web/data/api/request';
import { decisionsApi } from '@web/data/api/decisions';

beforeEach(() => { vi.clearAllMocks(); });

describe('decision link transport (inner#2244)', () => {
  it('reads what a link points at with the token in the body, never in the path', async () => {
    vi.mocked(apiPost).mockResolvedValue({ kind: 'studio_invite' });
    await decisionsApi.view('tok-abc');
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/decisions/view', { token: 'tok-abc' });
    expect(apiGet).not.toHaveBeenCalled();
  });
});
