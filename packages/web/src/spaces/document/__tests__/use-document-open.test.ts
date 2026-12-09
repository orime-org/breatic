// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2351 — the open flow of one body: a picked file is read, waits for the
 * user's choice, and once written the caret is back in the body, so the
 * Cmd/Ctrl+Z the notice names takes the write away at once, as a snapshot
 * restore leaves it (DocumentVersionArea).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type * as React from 'react';

import { useDocumentOpen } from '@web/spaces/document/use-document-open';

import { open, unmountAll, type Editor } from './paste-harness';

afterEach(unmountAll);

/**
 * A change event of the file picker holding one file.
 * @param file - The file.
 * @returns The event.
 */
function picked(file: File): React.ChangeEvent<HTMLInputElement> {
  return { target: { files: [file], value: 'C:\\fakepath\\x' } } as unknown as React.ChangeEvent<HTMLInputElement>;
}

/**
 * Whether the focus is inside the body.
 * @param editor - The body's editor.
 * @returns Whether it is.
 */
function focusIn(editor: Editor): boolean {
  return editor.domElement?.contains(document.activeElement) === true;
}

describe.each(['insert', 'replace'] as const)('useDocumentOpen %s', (choice) => {
  it('puts the caret back in the body once the file is written', async () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'live' }]);
    const onLanded = vi.fn();
    const { result } = renderHook(() => useDocumentOpen({ handle: { editor, undoManager: manager }, writeAccess: 'granted', onLanded }));
    (document.activeElement as HTMLElement | null)?.blur();

    act(() => result.current.onPicked(picked(new File(['# Title'], 'a.md'))));
    await waitFor(() => expect(result.current.waitingName).toBe('a.md'));
    act(() => result.current[choice]());

    await waitFor(() => expect(focusIn(editor)).toBe(true));
    expect(result.current.waitingName).toBeNull();
  });
});

describe('useDocumentOpen cancel', () => {
  it('writes nothing and leaves the focus where it was', async () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'live' }]);
    const { result } = renderHook(() => useDocumentOpen({ handle: { editor, undoManager: manager }, writeAccess: 'granted', onLanded: vi.fn() }));
    (document.activeElement as HTMLElement | null)?.blur();

    act(() => result.current.onPicked(picked(new File(['# Title'], 'a.md'))));
    await waitFor(() => expect(result.current.waitingName).toBe('a.md'));
    act(() => result.current.cancel());

    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(focusIn(editor)).toBe(false);
    expect(manager.undoStack.length).toBe(0);
  });
});
