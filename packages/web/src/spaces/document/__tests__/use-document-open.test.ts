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
import { t } from '@breatic/shared';

vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

import { toast } from '@web/lib/toast';
import { useDocumentOpen } from '@web/spaces/document/use-document-open';

import { open, settled, unmountAll, type Editor } from './paste-harness';
import { plainWords } from '@web/lib/slotted-text';

afterEach(() => {
  unmountAll();
  vi.clearAllMocks();
});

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

describe('useDocumentOpen with a file that reads into nothing', () => {
  it.each([
    ['blank.txt', ' \n\n ', 0],
    ['cover.md', '![](images/cover.png)\n', 1],
    ['app.html', '<title>App</title><div id="root"></div><script>var x = 1</script>', 0],
  ] as const)('%s opens no dialog, says no text was found and counts the pictures left out', async (name, body, lost) => {
    const { editor, manager, sink } = open([{ type: 'paragraph', content: 'live' }]);
    const { result } = renderHook(() => useDocumentOpen({ handle: { editor, undoManager: manager }, writeAccess: 'granted', onLanded: vi.fn() }));

    act(() => result.current.onPicked(picked(new File([body], name))));
    await waitFor(() => expect(plainWords(vi.mocked(toast.error).mock.calls[0]?.[0] as React.ReactNode)).toBe(t('spaces.document.open.empty', { file: name })));
    await settled();

    expect(result.current.waitingName).toBeNull();
    expect(result.current.opening).toBe(false);
    if (lost > 0) expect(sink.onLeftOut).toHaveBeenCalledWith(lost);
    else expect(sink.onLeftOut).not.toHaveBeenCalled();
    expect(manager.undoStack.length).toBe(0);
  });
});

describe('useDocumentOpen replace', () => {
  it('shows the first written block, as an insert does', async () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'live' }]);
    const onLanded = vi.fn();
    const { result } = renderHook(() => useDocumentOpen({ handle: { editor, undoManager: manager }, writeAccess: 'granted', onLanded }));

    act(() => result.current.onPicked(picked(new File(['# Title'], 'a.md'))));
    await waitFor(() => expect(result.current.waitingName).toBe('a.md'));
    act(() => result.current.replace());

    expect(onLanded).toHaveBeenCalledTimes(1);
    expect(onLanded).toHaveBeenCalledWith((editor.document[0] as unknown as { id: string }).id);
  });
});

describe('useDocumentOpen notices with a long file name', () => {
  const LONG = 'Q4_campaign_script_final_v2_approved_by_client_revised_for_legal_and_localisation_review_round_3';

  it('shortens the name in the middle, keeping its start and its extension', async () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'live' }]);
    const { result } = renderHook(() => useDocumentOpen({ handle: { editor, undoManager: manager }, writeAccess: 'granted', onLanded: vi.fn() }));

    act(() => result.current.onPicked(picked(new File(['# Title'], `${LONG}.md`))));
    await waitFor(() => expect(result.current.waitingName).toBe(`${LONG}.md`));
    act(() => result.current.replace());

    const notice = plainWords(vi.mocked(toast.success).mock.calls[0]?.[0] as React.ReactNode);
    const shown = /\u201c(.*)\u201d/u.exec(notice)?.[1] ?? '';
    expect(shown.startsWith('Q4_campaign_script')).toBe(true);
    expect(shown.endsWith('round_3.md')).toBe(true);
    expect(shown).toContain('\u2026');
    expect([...shown].length).toBeLessThanOrEqual(40);
  });

  it('shortens the name the same way when the file reads into nothing', async () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'live' }]);
    const { result } = renderHook(() => useDocumentOpen({ handle: { editor, undoManager: manager }, writeAccess: 'granted', onLanded: vi.fn() }));

    act(() => result.current.onPicked(picked(new File([' '], `${LONG}.txt`))));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());

    const notice = plainWords(vi.mocked(toast.error).mock.calls[0]?.[0] as React.ReactNode);
    expect(notice).not.toContain(LONG);
    expect(notice).toContain('round_3.txt');
  });

  it('keeps a short name whole', async () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'live' }]);
    const { result } = renderHook(() => useDocumentOpen({ handle: { editor, undoManager: manager }, writeAccess: 'granted', onLanded: vi.fn() }));

    act(() => result.current.onPicked(picked(new File(['# Title'], 'outline.md'))));
    await waitFor(() => expect(result.current.waitingName).toBe('outline.md'));
    act(() => result.current.replace());

    expect(plainWords(vi.mocked(toast.success).mock.calls[0]?.[0] as React.ReactNode)).toBe(t('spaces.document.open.replaced', { file: 'outline.md' }));
  });
});
