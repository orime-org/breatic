// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A block drag out in the page margin (inner#1314 design §5.2) is held to the
 * box of the body's lines, also while a refused composition is written in a
 * hidden spot ahead of them (inner#2487).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NodeSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import * as Y from 'yjs';

import { documentBodyFragment } from '@breatic/shared';

import { compositionEvent } from '@web/features/collab-editor/__tests__/helpers/browser-composition';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { columnDropHook } from '@web/spaces/document/document-column-landing';
import { DROP_MARGIN } from '@web/spaces/document/document-margin-drop';
import { para } from '@web/spaces/document/__tests__/column-fixtures';

let editor: ReturnType<typeof buildDocumentEditor>;
let margin: HTMLElement;

/**
 * Where a node of the body starts.
 * @param matches - Which node.
 * @returns Its position.
 */
function posOf(matches: (node: PMNode) => boolean): number {
  let found = -1;
  editor.prosemirrorState.doc.descendants((node, pos) => {
    if (found < 0 && matches(node)) found = pos;
  });
  return found;
}

beforeEach(() => {
  editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()) });
  document.body.innerHTML = '<div data-radix-scroll-area-viewport=""><div id="host"></div><div id="margin"></div></div>';
  margin = document.querySelector<HTMLElement>('#margin')!;
  editor.mount(document.querySelector<HTMLElement>('#host')!);
  editor.replaceBlocks(editor.document, [para('a'), { type: 'divider' }, para('b')] as never);
  const view = editor.prosemirrorView;
  view.dom.getBoundingClientRect = () => new DOMRect(400, 0, 700, 600);
  view.dom.querySelector('.bn-block-group')!.getBoundingClientRect = () => new DOMRect(450, 20, 600, 500);
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, posOf((node) => node.type.name === 'divider'))));
});

afterEach(() => {
  editor.unmount();
  document.body.innerHTML = '';
});

describe.each([['as it is', false], ['with a refused composition running', true]])('a block drag in the margin, %s', (_what, composing) => {
  beforeEach(() => {
    if (!composing) return;
    compositionEvent(editor.prosemirrorView, 'start');
    expect(editor.prosemirrorView.dom.firstElementChild?.hasAttribute('data-composition-spot')).toBe(true);
  });

  it('is sent on to the body at the edge of its lines', () => {
    const view = editor.prosemirrorView;
    view.dragging = { slice: view.state.selection.content(), move: true } as never;
    const sent: [number, number][] = [];
    // Read on its way in: drawing the drop line needs a layout jsdom has not.
    view.dom.parentElement!.addEventListener('dragover', (event) => {
      if (event.target !== view.dom) return;
      event.stopPropagation();
      sent.push([event.clientX, event.clientY]);
    }, true);
    margin.dispatchEvent(new MouseEvent('dragover', { bubbles: true, clientX: 400 - DROP_MARGIN - 50, clientY: 200 }));
    expect(sent).toEqual([[450, 200]]);
  });

  it('lands beside the line level with the pointer', () => {
    const view = editor.prosemirrorView;
    const inA = posOf((node) => node.text === 'a');
    view.posAtCoords = () => ({ pos: inA, inside: -1 });
    Object.defineProperty(view.dom, 'clientWidth', { configurable: true, value: 768 });
    view.dom.querySelector('.bn-block-content')!.getBoundingClientRect = () => new DOMRect(450, 90, 600, 20);
    const dragged = (editor.document as unknown as { id: string }[])[2]!.id;
    const event = Object.assign(new MouseEvent('dragover', { clientX: 1050, clientY: 100 }), { synthetic: true });
    expect(columnDropHook(() => null as never, () => dragged)({ view, event } as never)).toMatchObject({ orientation: 'block-vertical-right' });
  });
});
