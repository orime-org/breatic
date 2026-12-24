// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The extract panel on screen (inner#2142 design 6): while on screen it hears
 * Escape typed in the body (the order against the AI dialog is pinned in
 * document-escape-order.test.ts); Escape inside the panel closes it; and its
 * items and insert buttons follow the session.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { setLocale, t, type ExtractItem } from '@breatic/shared';

import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import type { ExtractSession } from '@web/spaces/document/document-extract-session';
import { DocumentExtractPanel } from '@web/spaces/document/DocumentExtractPanel';
import type { DocumentExtract } from '@web/spaces/document/use-document-extract';
import type { DocumentStyles } from '@web/spaces/document/use-document-styles';
import { ownDirection } from '@web/test-utils/own-direction';
import { expectNamesCut, expectOnNeighboursSide, expectPartsApart } from '@web/test-utils/__tests__/one-piece';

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
function show(session: ExtractSession, herePaused = false, hidden = false, styles: DocumentStyles = STYLES): { dispatch: ReturnType<typeof vi.fn>; insert: ReturnType<typeof vi.fn> } {
  const dispatch = vi.fn();
  const insert = vi.fn();
  const extract: DocumentExtract = { session, herePaused, open: vi.fn(), dispatch, insert };
  render(
    <DocumentExtractPanel
      extract={extract}
      styles={styles}
      documentName='Episode 1'
      otherDocuments={[]}
      editor={{ prosemirrorState: { doc: { descendants: () => undefined } as never } }}
      onEditStyles={vi.fn()}
      hidden={hidden}
    />,
  );
  return { dispatch, insert };
}

const DONE: ExtractSession = { state: 'done', kind: 'character', seq: 1, entries: [{ item: LIN, checked: true, calls: [0] }], styleId: null };

describe('the heading (inner#2466)', () => {
  it.each(['en', 'ar'])('cuts the document\'s name at its own end and keeps the words around it whole in %s', (locale) => {
    setLocale(locale);
    show(DONE);
    const heading = screen.getByTestId('doc-extract-close').parentElement!;
    expectNamesCut(heading, ['Episode 1']);
    expect(heading).toHaveTextContent(t('spaces.document.extract.read', { document: 'Episode 1' }));
  });

  it.each(['en', 'ar'])('starts the sentence after the title with its own words in %s', (locale) => {
    setLocale(locale);
    show(DONE);
    const heading = screen.getByTestId('doc-extract-close').parentElement!;
    expect([...heading.querySelectorAll('*')].map((one) => one.textContent)).toContain(t('spaces.document.extract.read', { document: 'Episode 1' }));
    expect(heading).not.toHaveTextContent('·');
  });
});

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

  it('when done with nothing found: the empty line alone, with no rule line and no list of items left out (inner#2142 design 17.1)', () => {
    show({ ...DONE, entries: [] });
    expect(screen.getByTestId('doc-extract-empty')).toHaveTextContent(t('spaces.document.extract.empty.character'));
    expect(screen.queryByTestId('doc-extract-skipped')).toBeNull();
    expect(screen.getByTestId('doc-extract-panel')).not.toHaveTextContent(/Rule:|2 or more/);
    expect(screen.queryAllByTestId('doc-extract-item')).toHaveLength(0);
  });

  it('lists an item even when it carries a stale skipped key, and draws no rule line', () => {
    const stale = { ...LIN, name: 'Ajie', skipped: true, skipReason: 'only in scene 4' } as ExtractItem;
    show({ ...DONE, entries: [{ item: stale, checked: true, calls: [0] }] });
    expect(screen.getAllByTestId('doc-extract-item')).toHaveLength(1);
    expect(screen.getByTestId('doc-extract-item')).toHaveTextContent('Ajie');
    expect(screen.queryByTestId('doc-extract-skipped')).toBeNull();
    expect(screen.getByTestId('doc-extract-panel')).not.toHaveTextContent(/Rule:/);
  });

  it.each(['en', 'ar'])('sets an item\'s scenes apart from the word before them in %s (inner#2466)', (locale) => {
    setLocale(locale);
    show(DONE);
    expectPartsApart(screen.getByTestId('doc-extract-item'), t('spaces.document.extract.scenes', { scenes: '1, 3' }), ['1, 3']);
  });

  it('greys insert out with nothing checked', () => {
    show({ ...DONE, entries: [{ item: LIN, checked: false, calls: [0] }] });
    expect(screen.getByTestId('doc-extract-insert')).toBeDisabled();
  });

  it('when failed: only Regenerate', () => {
    show({ ...DONE, state: 'failed', entries: [] });
    expect(screen.getByTestId('doc-extract-retry')).toBeInTheDocument();
    expect(screen.queryByTestId('doc-extract-insert')).toBeNull();
  });
});

describe('the style it applies (design 6.2)', () => {
  const film = { stored: { id: 'st-1', presetId: 'impasto-oil', name: null, text: null }, name: 'Palette-knife impasto oil', text: 'thick paint' };
  const mine = { stored: { id: 'st-2', presetId: null, name: 'Mine', text: 'ink' }, name: 'Mine', text: 'ink' };

  it('falls back to the default when the chosen style was deleted', () => {
    show({ ...DONE, styleId: 'gone' }, false, false, { ...STYLES, styles: [film, mine], defaultId: 'st-1' });
    expect(screen.getByTestId('doc-extract-style')).toHaveTextContent('Palette-knife impasto oil');
  });

  it('keeps no style when the user chose none', () => {
    show({ ...DONE, styleId: null }, false, false, { ...STYLES, styles: [film], defaultId: 'st-1' });
    expect(screen.getByTestId('doc-extract-style')).not.toHaveTextContent('Palette-knife impasto oil');
  });

  it('sets the chosen style\'s name apart on its button (inner#2466)', () => {
    show({ ...DONE, styleId: 'st-1' }, false, false, { ...STYLES, styles: [film] });
    expectOnNeighboursSide(screen.getByTestId('doc-extract-style'), film.name);
  });

  it('cuts a style\'s words at their own end in the list (inner#2466)', async () => {
    show(DONE, false, false, { ...STYLES, styles: [film] });
    fireEvent.keyDown(screen.getByTestId('doc-extract-style'), { key: 'Enter' });
    expect(ownDirection(await screen.findByRole('menu'), 'thick paint')).toEqual({ dir: 'auto', from: 'thick paint' });
  });

  it('starts a style\'s name on the side of the list (inner#2466)', async () => {
    show(DONE, false, false, { ...STYLES, styles: [film] });
    fireEvent.keyDown(screen.getByTestId('doc-extract-style'), { key: 'Enter' });
    expectOnNeighboursSide(await screen.findByRole('menu'), film.name);
  });

  it('waits for a film style\'s words before inserting', () => {
    show({ ...DONE, styleId: 'st-1' }, false, false, { ...STYLES, styles: [film], defaultId: 'st-1', words: 'loading' });
    expect(screen.getByTestId('doc-extract-insert')).toBeDisabled();
  });

  it('greys insert out when a film style\'s words failed', () => {
    show({ ...DONE, styleId: 'st-1' }, false, false, { ...STYLES, styles: [film, mine], defaultId: 'st-1', words: 'failed' });
    expect(screen.getByTestId('doc-extract-insert')).toBeDisabled();
  });

  it('lets a style the user wrote through while film words fail', () => {
    show({ ...DONE, styleId: 'st-2' }, false, false, { ...STYLES, styles: [film, mine], defaultId: 'st-1', words: 'failed' });
    expect(screen.getByTestId('doc-extract-insert')).not.toBeDisabled();
  });
});

describe('a shot extraction (inner#2142 design 17.2)', () => {
  const SHOT = {
    name: 'Shot 1 Lin Xia waits at the gate',
    scenes: '1',
    fields: { shotSize: 'wide', angle: '', movement: 'static', picture: 'Lin Xia at the gate', sound: 'bell', duration: '4s', notes: '' },
    suggestions: [{ field: 'angle', value: 'eye level', basis: 'scene 1' }],
  } as unknown as ExtractItem;
  const SHOTS = { ...DONE, kind: 'shot', entries: [{ item: SHOT, checked: true, calls: [0] }] } as unknown as ExtractSession;
  const FIELDS = ['shotSize', 'angle', 'movement', 'picture', 'sound', 'duration', 'notes'];

  it('titles the panel Shot extraction', () => {
    show(SHOTS);
    expect(screen.getByTestId('doc-extract-panel')).toHaveTextContent(t('spaces.document.rail.extract.shot'));
    expect(t('spaces.document.rail.extract.shot')).toBe('Shot extraction');
  });

  it('shows each shot with its seven fields, an empty one marked missing with its suggestion', () => {
    show(SHOTS);
    const row = screen.getByTestId('doc-extract-item');
    for (const field of FIELDS) {
      const name = t(`spaces.document.settings.field.${field}`);
      expect(name).not.toBe(`spaces.document.settings.field.${field}`);
      expect(row).toHaveTextContent(name);
    }
    expect(row).toHaveTextContent('Lin Xia at the gate');
    expect(row).toHaveTextContent('eye level');
  });

  it('says no shot was found when none came back', () => {
    show({ ...SHOTS, entries: [] } as ExtractSession);
    const empty = t('spaces.document.extract.empty.shot');
    expect(empty).not.toBe('spaces.document.extract.empty.shot');
    expect(screen.getByTestId('doc-extract-empty')).toHaveTextContent(empty);
  });
});

describe('the titles of the four extractions', () => {
  it.each([
    ['character', 'Character extraction'],
    ['scene', 'Scene extraction'],
    ['prop', 'Prop extraction'],
  ] as const)('titles the %s panel %s', (kind, title) => {
    show({ ...DONE, kind });
    expect(screen.getByTestId('doc-extract-panel')).toHaveTextContent(title);
  });
});
