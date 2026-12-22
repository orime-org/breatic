// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The direction of the words is worked out on the page and never stored
 * (inner#2466): the shared body of a text node holds what was typed in it and
 * nothing else, whatever scripts it mixes.
 */
import { Editor } from '@tiptap/core';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import * as Y from 'yjs';

import { buildTextNodeExtensions } from '@web/spaces/canvas/nodes/TextNodeEditor';

const line = fc.string({ unit: fc.constantFrom('a', 'Z', '7', '.', '(', 'م', 'ل', 'א', '中'), minLength: 1, maxLength: 12 });

/**
 * An editor on a body, as the canvas mounts it.
 * @param body - The shared body.
 * @returns The editor.
 */
function open(body: Y.XmlFragment): Editor {
  return new Editor({ element: document.createElement('div'), extensions: buildTextNodeExtensions({ fragment: body, placeholder: '' }) });
}

it('stores the words alone, and opening them again writes nothing', () => {
  fc.assert(fc.property(fc.array(line, { minLength: 1, maxLength: 5 }), (lines) => {
    const doc = new Y.Doc();
    const body = doc.getXmlFragment('body');
    const writer = open(body);
    lines.forEach((words, index) => {
      if (index > 0) writer.commands.splitBlock();
      writer.view.dispatch(writer.state.tr.insertText(words));
    });
    writer.destroy();
    expect(body.toString()).toBe(lines.map((words) => `<paragraph>${words}</paragraph>`).join(''));

    const stored = Y.encodeStateAsUpdate(doc);
    open(body).destroy();
    expect(Y.encodeStateAsUpdate(doc)).toEqual(stored);
  }), { numRuns: 40 });
});
