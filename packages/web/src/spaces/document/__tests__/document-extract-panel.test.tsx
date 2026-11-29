// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The extract panel on screen (inner#2142 design 6): while on screen it hears
 * Escape typed in the body (the order against the AI dialog is pinned in
 * document-escape-order.test.ts); Escape inside the panel closes it; and its
 * items, tags and insert buttons follow the session.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import type { ExtractItem } from '@breatic/shared';

import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import type { ExtractSession } from '@web/spaces/document/document-extract-session';
import { DocumentExtractPanel } from '@web/spaces/document/DocumentExtractPanel';
import type { DocumentExtract } from '@web/spaces/document/use-document-extract';
import type { DocumentStyles } from '@web/spaces/document/use-document-styles';

const heard = vi.hoisted(() => ({ listeners: new Set<() => void>() }));

vi.mock('@web/spaces/document/document-ai-range', () => ({
  onExtractEscape: (_editor: object, listener: () => void) => {
    heard.listeners.add(listener);
    return () => heard.listeners.delete(listener);
  },
}));

beforeEach(() => {
  heard.listeners.clear();
});

const LIN: ExtractItem = {
  name: 'Lin Xia',
  skipped: false,
  skipReason: '',
  scenes: '1, 3',
  fields: { age: '17', gender: '', identity: '', look: '', outfit: '', personality: '' },
  suggestions: [],
};

const STYLES: DocumentStyles = { styles: [], defaultId: null, words: 'ready', send: null };

/**
 * The panel over a session, with a body element of its own.
 * @param session - The session.
 * @param herePaused - Whether this document is full.
 * @param hidden - Whether the panel is out of sight.
 * @returns The dispatch and insert doubles.
 */
function show(session: ExtractSession, herePaused = false, hidden = false): { dispatch: ReturnType<typeof vi.fn>; insert: ReturnType<typeof vi.fn> } {
  const dispatch = vi.fn();
  const insert = vi.fn();
  const extract: DocumentExtract = { session, herePaused, open: vi.fn(), dispatch, insert };
  render(
    <DocumentExtractPanel
      extract={extract}
      styles={STYLES}
      documentName='Episode 1'
      otherDocuments={[]}
      editor={{ prosemirrorState: { doc: { descendants: () => undefined } as never } }}
      onEditStyles={vi.fn()}
      hidden={hidden}
    />,
  );
  return { dispatch, insert };
}

const DONE: ExtractSession = { state: 'done', kind: 'character', seq: 1, entries: [{ item: LIN, status: 'new', checked: true }], styleId: null };

describe('Escape', () => {
  it('in the body closes the panel while it is on screen', () => {
    const { dispatch } = show(DONE);
    heard.listeners.forEach((listener) => listener());
    expect(dispatch).toHaveBeenCalledWith({ type: 'close' });
  });

  it('in the body is left alone while the panel is out of sight', () => {
    show(DONE, false, true);
    expect(heard.listeners.size).toBe(0);
  });

  it('inside the panel closes it', () => {
    const { dispatch } = show(DONE);
    fireEvent.keyDown(screen.getByTestId('doc-extract-panel'), { key: 'Escape' });
    expect(dispatch).toHaveBeenCalledWith({ type: 'close' });
  });
});

describe('what the panel shows', () => {
  it('while streaming: the items so far, the reading line and Stop', () => {
    show({ ...DONE, state: 'streaming' });
    expect(screen.getAllByTestId('doc-extract-item')).toHaveLength(1);
    expect(screen.getByTestId('doc-extract-reading')).toBeInTheDocument();
    expect(screen.getByTestId('doc-extract-stop')).toBeInTheDocument();
    expect(screen.queryByTestId('doc-extract-insert')).toBeNull();
  });

  it('when done with nothing found: the empty line, and the items left out with their reason', () => {
    const skipped = { ...LIN, name: 'Ajie', skipped: true, skipReason: 'only in scene 4' };
    show({ ...DONE, entries: [{ item: skipped, status: 'new', checked: false }] });
    expect(screen.getByTestId('doc-extract-empty')).toBeInTheDocument();
    expect(screen.getByTestId('doc-extract-skipped')).toHaveTextContent('Ajie (only in scene 4)');
    expect(screen.queryAllByTestId('doc-extract-item')).toHaveLength(0);
  });

  it('greys insert out with nothing checked', () => {
    show({ ...DONE, entries: [{ item: LIN, status: 'same', checked: false }] });
    expect(screen.getByTestId('doc-extract-insert')).toBeDisabled();
  });

  it('when failed: only Regenerate', () => {
    show({ ...DONE, state: 'failed', entries: [] });
    expect(screen.getByTestId('doc-extract-retry')).toBeInTheDocument();
    expect(screen.queryByTestId('doc-extract-insert')).toBeNull();
  });
});
