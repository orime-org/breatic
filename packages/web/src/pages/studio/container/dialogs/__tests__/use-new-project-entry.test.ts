// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Which studios New Project offers, and when it says the ceiling is reached instead (inner#1040 L1, L9, L10). */

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TierLimitsAnswer } from '@breatic/shared';

import { useTierLimitPrompt } from '@web/data/tier-limit/tier-limit-prompt';
import { useNewProjectEntry } from '@web/pages/studio/container/dialogs/use-new-project-entry';

const apiGet = vi.hoisted(() => vi.fn());
vi.mock('@web/data/api/request', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/request')>()),
  apiGet,
}));

const STUDIOS = [{ id: 'mine', name: 'Mine' }, { id: 'team', name: 'Team' }];

/**
 * Answer the read with these studios full.
 * @param ids - The full studios.
 */
function full(...ids: string[]): void {
  const answer: TierLimitsAnswer = { full: ids.map((studioId) => ({ limit: 'projects', max: 3, remedy: studioId === 'mine' ? 'upgrade' : 'ask_admin', studioId })) };
  apiGet.mockResolvedValue(answer);
}

/**
 * Press the entry and let its read land.
 * @param here - The studio whose page the entry is on, if any.
 * @returns The entry after the press.
 */
async function pressed(here?: string): Promise<ReturnType<typeof useNewProjectEntry>> {
  const { result } = renderHook(() => useNewProjectEntry(STUDIOS, here ?? 'mine', here));
  await act(async () => { result.current.press(); });
  await waitFor(() => expect(result.current.open || useTierLimitPrompt.getState().prompt !== null).toBe(true));
  return result.current;
}

const prompt = (): unknown => useTierLimitPrompt.getState().prompt;

beforeEach(() => {
  apiGet.mockReset();
  useTierLimitPrompt.setState({ prompt: null });
});

describe('useNewProjectEntry', () => {
  it('opens with every studio available while there is room', async () => {
    full();
    const entry = await pressed();
    expect(entry.studios.map((studio) => studio.full)).toEqual([false, false]);
    expect(entry.defaultStudioId).toBe('mine');
  });

  it('marks a full studio and starts on the first one with room', async () => {
    full('mine');
    const entry = await pressed();
    expect(entry.open).toBe(true);
    expect(entry.studios.map((studio) => studio.full)).toEqual([true, false]);
    expect(entry.defaultStudioId).toBe('team');
  });

  it('says so instead of opening when every studio is full, with the step of the usual one', async () => {
    full('team', 'mine');
    const entry = await pressed();
    expect(entry.open).toBe(false);
    expect(prompt()).toEqual({ reached: { limit: 'projects', max: 3, remedy: 'upgrade' }, doing: 'upload', everyStudio: true });
  });

  it('lets only the studio in view decide on its own page', async () => {
    full('team');
    expect((await pressed('team')).open).toBe(false);
    expect(prompt()).toEqual({ reached: { limit: 'projects', max: 3, remedy: 'ask_admin' }, doing: 'upload', everyStudio: false });
    useTierLimitPrompt.setState({ prompt: null });
    expect((await pressed('mine')).open).toBe(true);
  });

  it('opens, and says nothing of a ceiling, while the list of studios has not loaded', async () => {
    full('mine');
    const { result } = renderHook(() => useNewProjectEntry([], undefined));
    await act(async () => { result.current.press(); });
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(prompt()).toBeNull();
  });

  it('opens when the read fails', async () => {
    apiGet.mockRejectedValue(new Error('offline'));
    const entry = await pressed();
    expect(entry.open).toBe(true);
    expect(entry.studios.every((studio) => !studio.full)).toBe(true);
  });
});
