// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { useAnnotationOpenStore } from '@web/features/annotation-mentions/annotation-open';
import { useAnnotationOpenRouting } from '@web/pages/project/use-annotation-open-routing';
import { toast } from '@web/lib/toast';

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

const SPACES: ProjectSpace[] = [{ id: 'd1', name: 'Notes', type: 'document' }];
const REQUEST = { annotationOpen: { spaceId: 'd1', target: { surface: 'document', threadId: 't1' } } };

/**
 * Runs the routing on a page reached from a bell notice.
 * @param state - The navigation state the notice carried.
 * @param open - Opens a Space.
 * @returns Nothing.
 */
function routeFrom(state: unknown, open: (spaceId: string) => void): void {
  const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
    <MemoryRouter initialEntries={[{ pathname: '/project/p1', state }]}>{children}</MemoryRouter>
  );
  renderHook(() => useAnnotationOpenRouting(SPACES, open, true), { wrapper });
}

beforeEach(() => {
  vi.mocked(toast.warning).mockClear();
  useAnnotationOpenStore.setState({ pending: null });
});

describe('routing a bell notice to its annotation (inner#2342 B4, B5)', () => {
  it('opens the Space and leaves the annotation for it to take', () => {
    const open = vi.fn();
    routeFrom(REQUEST, open);
    expect(open).toHaveBeenCalledWith('d1');
    expect(useAnnotationOpenStore.getState().pending).toEqual(REQUEST.annotationOpen);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('says the Space is gone and opens nothing when it was deleted', () => {
    const open = vi.fn();
    routeFrom({ annotationOpen: { ...REQUEST.annotationOpen, spaceId: 'gone' } }, open);
    expect(toast.warning).toHaveBeenCalledWith('This Space was deleted');
    expect(open).not.toHaveBeenCalled();
    expect(useAnnotationOpenStore.getState().pending).toBeNull();
  });
});
