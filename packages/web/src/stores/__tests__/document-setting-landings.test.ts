// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Setting cards waiting for another document (inner#2142 design 13.4): a
 * target that cannot open its editor ends every entry waiting for it, once,
 * and says so; entries for other documents wait on.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { toast } from '@web/lib/toast';
import { useDocumentSettingLandings, useEndSettingLandingsWhen } from '@web/stores/document-setting-landings';

/**
 * An entry waiting for a document.
 * @param id - Its id.
 * @param spaceId - The document.
 * @returns The entry.
 */
function waiting(id: string, spaceId: string): Parameters<ReturnType<typeof useDocumentSettingLandings.getState>['add']>[0] {
  return { id, spaceId, kind: 'character', items: [], style: { name: '', text: '' }, sourceSpaceId: 'sp-1', heading: 'Characters', note: '' };
}

beforeEach(() => {
  useDocumentSettingLandings.getState().reset();
});

describe('a target document that cannot open', () => {
  it('ends every entry waiting for it as failed, and leaves the others', () => {
    const error = vi.spyOn(toast, 'error');
    const { add } = useDocumentSettingLandings.getState();
    add(waiting('a', 'sp-2'));
    add(waiting('b', 'sp-2'));
    add(waiting('c', 'sp-3'));

    renderHook(() => useEndSettingLandingsWhen('sp-2', true));

    expect(Object.keys(useDocumentSettingLandings.getState().pending)).toEqual(['c']);
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it('leaves its entries waiting while it can open', () => {
    useDocumentSettingLandings.getState().add(waiting('a', 'sp-2'));

    renderHook(() => useEndSettingLandingsWhen('sp-2', false));

    expect(Object.keys(useDocumentSettingLandings.getState().pending)).toEqual(['a']);
  });
});
