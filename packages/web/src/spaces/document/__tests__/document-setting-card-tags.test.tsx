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

import { documentBodyFragment } from '@breatic/shared';

import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { readSettingCards, settingCardBlock } from '@web/spaces/document/document-setting-card';
import { newSettingCards } from '@web/spaces/document/document-setting-model';
import { DocumentSettingCards } from '@web/spaces/document/DocumentSettingCards';

type Editor = ReturnType<typeof buildDocumentEditor>;

const mounted: Editor[] = [];

afterEach(() => {
  for (const editor of mounted.splice(0)) editor.unmount();
  document.body.innerHTML = '';
});

/**
 * A document holding one character card, its Look cell holding the given
 * blocks.
 * @param look - The blocks in the Look cell.
 * @returns The mounted editor.
 */
function cardWithLook(...look: Record<string, unknown>[]): Editor {
  const suggestions = [{ field: 'look' as const, value: 'short hair', basis: 'scene 3' }];
  const item = { name: 'Lin Xia', skipped: false, skipReason: '', scenes: '1', fields: { age: '', gender: '', identity: '', look: 'scar', outfit: '', personality: '' }, suggestions };
  const [card] = newSettingCards([item], 'character', { name: '', text: '' }, { spaceId: 'sp-1' });
  const block = settingCardBlock(card!) as { children: { children: { props: { field: string }; children: unknown[] }[] }[] };
  block.children.flatMap((row) => row.children).find((cell) => cell.props.field === 'look')!.children = look;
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
    const editor = cardWithLook({ type: 'paragraph', content: 'scar' });
    render(<DocumentSettingCards editor={editor as never} readOnly={false} />);

    expect(within(lookHead()).queryByText('Missing')).toBeNull();
  });

  it('shows for a field left empty', () => {
    const editor = cardWithLook({ type: 'paragraph' });
    render(<DocumentSettingCards editor={editor as never} readOnly={false} />);

    expect(within(lookHead()).getByText('Missing')).toBeInTheDocument();
  });
});

describe('an empty field\'s suggestion', () => {
  it('shows with its basis, and Use writes it in', () => {
    const editor = cardWithLook({ type: 'paragraph' });
    render(<DocumentSettingCards editor={editor as never} readOnly={false} />);
    const foot = screen.getAllByTestId('doc-card-field-foot').find((el) => el.textContent?.includes('short hair'))!;
    expect(foot).toHaveTextContent('AI suggestion: short hair');
    expect(foot).toHaveTextContent('(scene 3)');

    fireEvent.click(within(foot).getByTestId('doc-card-adopt'));

    expect(readSettingCards(editor.prosemirrorState.doc)[0]!.card.fields.look!.text).toBe('short hair');
    expect(within(lookHead()).queryByText('Missing')).toBeNull();
  });
});
