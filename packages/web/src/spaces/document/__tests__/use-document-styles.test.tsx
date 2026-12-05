// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A change to the style settings that fails is told as a change that was not
 * saved (inner#2142 design 9.2), under its own title; the "could not load"
 * line belongs to the film style words.
 */

import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { ProjectRpcProvider } from '@web/data/yjs/project-rpc-context';
import { useDocumentStyles } from '@web/spaces/document/use-document-styles';

describe('a style change sent to the page', () => {
  it('names the change, not the loading, as what failed', async () => {
    const rpc = vi.fn(async () => ({ id: 'r1', ok: true }) as never);
    const { result } = renderHook(() => useDocumentStyles('project-styles-test'), {
      wrapper: ({ children }) => <ProjectRpcProvider send={rpc as never}>{children}</ProjectRpcProvider>,
    });

    await result.current.send!({ type: 'documentStyle:makeDefault', payload: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } } as never);

    expect(rpc).toHaveBeenCalledWith(expect.anything(), 'spaces.document.styles.changeFailed');
  });
});
