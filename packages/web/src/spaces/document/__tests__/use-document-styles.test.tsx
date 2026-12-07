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
import { cardStyleFor, useDocumentStyles, type DocumentStyles, type ShownStyle } from '@web/spaces/document/use-document-styles';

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

describe('the style a setting card is written with (inner#2322)', () => {
  const FILM = { stored: { id: 'film', presetId: 'noir', name: null, text: null }, name: 'Noir', text: 'hard shadows' } as unknown as ShownStyle;
  const OWN = { stored: { id: 'own', presetId: null, name: 'Mine', text: 'soft' }, name: 'Mine', text: 'soft' } as unknown as ShownStyle;
  const styles = (words: DocumentStyles['words']): Pick<DocumentStyles, 'styles' | 'defaultId' | 'words'> => ({ styles: [FILM, OWN], defaultId: 'film', words });

  it('is the film style\'s words once they are in, and where they are until then', () => {
    expect(cardStyleFor(styles('ready'), 'film')).toEqual({ name: 'Noir', text: 'hard shadows' });
    expect(cardStyleFor(styles('loading'), 'film')).toBe('loading');
    expect(cardStyleFor(styles('failed'), 'film')).toBe('failed');
  });

  it('is a style the user wrote whatever the film words are doing, and empty for no style', () => {
    expect(cardStyleFor(styles('loading'), 'own')).toEqual({ name: 'Mine', text: 'soft' });
    expect(cardStyleFor(styles('failed'), null)).toEqual({ name: '', text: '' });
  });

  it('falls back to the default once the chosen style is gone, as an extract does', () => {
    expect(cardStyleFor(styles('loading'), 'deleted')).toBe('loading');
  });
});
