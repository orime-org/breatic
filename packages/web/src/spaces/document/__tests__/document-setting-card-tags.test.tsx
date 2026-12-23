// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a card field shows (inner#2142 design 4.2): "missing" for an empty
 * field and no other; an empty field's AI suggestion with its basis, which
 * Use writes in.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import * as Y from 'yjs';

import { documentBodyFragment, setLocale, t } from '@breatic/shared';

import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { readSettingCards, settingCardBlock } from '@web/spaces/document/document-setting-card';
import { newSettingCards } from '@web/spaces/document/document-setting-model';
import { DocumentSettingCards } from '@web/spaces/document/DocumentSettingCards';
import { ownDirection } from '@web/test-utils/own-direction';
import { expectOnNeighboursSide, expectPartsApart } from '@web/test-utils/__tests__/one-piece';

type Editor = ReturnType<typeof buildDocumentEditor>;

const mounted: Editor[] = [];

afterEach(() => {
  for (const editor of mounted.splice(0)) editor.unmount();
  document.body.innerHTML = '';
});

/**
 * A document holding one character card.
 * @param look - What its Look field says.
 * @returns The mounted editor.
 */
function cardWithLook(look: string): Editor {
  const suggestions = [{ field: 'look' as const, value: 'short hair', basis: 'scene 3' }];
  const item = { name: 'Lin Xia', scenes: '1', fields: { age: '', gender: '', identity: '', look, outfit: '', personality: '' }, suggestions };
  const [card] = newSettingCards([item], 'character', { name: '', text: '' }, { spaceId: 'sp-1' });
  const block = settingCardBlock(card!);
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()) });
  const host = document.createElement('div');
  document.body.appendChild(host);
  editor.mount(host);
  mounted.push(editor);
  editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'lead' }, block] as never);
  return editor;
}

/**
 * The tag line above the Look field.
 * @returns It.
 */
function lookHead(): HTMLElement {
  return screen.getAllByTestId('doc-card-field-head').find((head) => head.textContent?.startsWith('Look'))!;
}

describe('the "missing" tag', () => {
  it('stays away from a field that holds words', () => {
    const editor = cardWithLook('scar');
    render(<DocumentSettingCards editor={editor as never} readOnly={false} />);

    expect(within(lookHead()).queryByText('Missing')).toBeNull();
    expect(lookHead()).not.toHaveAttribute('data-card-missing');
  });

  it('shows for a field left empty', () => {
    const editor = cardWithLook('');
    render(<DocumentSettingCards editor={editor as never} readOnly={false} />);

    expect(within(lookHead()).getByText('Missing')).toBeInTheDocument();
    expect(lookHead()).toHaveAttribute('data-card-missing');
  });
});

describe('an empty field\'s suggestion', () => {
  it('shows with its basis, and Use writes it in', () => {
    const editor = cardWithLook('');
    render(<DocumentSettingCards editor={editor as never} readOnly={false} />);
    const foot = screen.getAllByTestId('doc-card-field-foot').find((el) => el.textContent?.includes('short hair'))!;
    expect(foot).toHaveTextContent('AI suggestion: short hair');
    expect(foot).toHaveTextContent('(scene 3)');
    expect(within(foot).getByText('short hair').closest('strong')).not.toBeNull();

    fireEvent.click(within(foot).getByTestId('doc-card-adopt'));

    expect(readSettingCards(editor.prosemirrorState.doc)[0]!.card.fields.look!.text).toBe('short hair');
    expect(within(lookHead()).queryByText('Missing')).toBeNull();
  });
});

describe('a shot card (inner#2142 design 17.2)', () => {
  /**
   * A document holding one shot card with no angle.
   * @returns The mounted editor.
   */
  function shotCard(): Editor {
    const item = {
      name: 'Shot 1 Lin Xia waits at the gate',
      scenes: '1',
      fields: { shotSize: 'wide', angle: '', movement: 'static', picture: 'Lin Xia at the gate', sound: 'bell', duration: '4s', notes: '' },
      suggestions: [{ field: 'angle', value: 'eye level', basis: 'scene 1' }],
    };
    const [card] = newSettingCards([item as never], 'shot' as never, { name: 'Oil', text: 'warm light' }, { spaceId: 'sp-1' });
    const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()) });
    const host = document.createElement('div');
    document.body.appendChild(host);
    editor.mount(host);
    mounted.push(editor);
    editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'lead' }, settingCardBlock(card!)] as never);
    return editor;
  }

  it('reads its prompt in the direction of the prompt\'s own words (inner#2466)', () => {
    render(<DocumentSettingCards editor={shotCard() as never} readOnly={false} />);
    const prompt = screen.getByTestId('doc-card-prompt');
    expect(ownDirection(prompt, 'wide')).toEqual({ dir: 'auto', from: prompt.textContent });
  });

  it.each(['en', 'ar'])('sets the style, the suggestion and its basis apart in %s (inner#2466)', (locale) => {
    setLocale(locale);
    render(<DocumentSettingCards editor={shotCard() as never} readOnly />);
    const foot = screen.getByTestId('doc-card-foot');
    expectPartsApart(foot, t('spaces.document.settings.promptStyle', { style: 'Oil' }), ['Oil']);
    expectOnNeighboursSide(foot.firstElementChild!, 'Oil');
    const value = 'eye level';
    const basis = 'scene 1';
    const field = screen.getAllByTestId('doc-card-field-foot').find((el) => el.textContent?.includes(value))!;
    expectPartsApart(field, t('spaces.document.settings.suggestion', { value }) + t('spaces.document.settings.basis', { basis }), [value, basis]);
    expect(within(field).getByText(value).closest('strong')).not.toBeNull();
  });

  it('is tagged as a shot', () => {
    render(<DocumentSettingCards editor={shotCard() as never} readOnly={false} />);
    expect(screen.getByTestId('doc-card-head')).toHaveTextContent(t('spaces.document.settings.kind.shot'));
    expect(t('spaces.document.settings.kind.shot')).not.toBe('spaces.document.settings.kind.shot');
  });

  it('prompts with its size, angle, movement and picture, a placeholder where the angle is empty, then its style', () => {
    render(<DocumentSettingCards editor={shotCard() as never} readOnly={false} />);
    const angle = t('spaces.document.settings.field.angle');
    expect(angle).not.toBe('spaces.document.settings.field.angle');
    const separator = t('spaces.document.settings.separator');
    expect(screen.getByTestId('doc-card-prompt').textContent).toBe(
      ['wide', t('spaces.document.settings.placeholder', { field: angle }), 'static', 'Lin Xia at the gate'].join(separator) + 'warm light',
    );
  });
});
