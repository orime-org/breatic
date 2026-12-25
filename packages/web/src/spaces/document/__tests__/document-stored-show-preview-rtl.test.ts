// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466 design 5.3.1: BlockNote took `showPreview` off its image, video
 * and audio blocks. A document stored before that still has it on them in
 * Yjs: it opens, is edited, and loses no block and nothing else of theirs.
 */

import { afterEach, expect, it } from 'vitest';
import * as Y from 'yjs';

import { documentBodyFragment, encodeInitialSpaceContent } from '@breatic/shared';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { positionOf } from '@web/spaces/document/__tests__/paste-harness';

type Editor = ReturnType<typeof buildDocumentEditor>;

const mounted: Editor[] = [];

afterEach(() => {
  mounted.splice(0).forEach((editor) => {
    editor.unmount();
  });
  document.body.innerHTML = '';
});

/** The media of the stored document: what each block says of itself. */
const MEDIA = [
  { type: 'image', props: { url: 'https://cdn.example/a.png', name: 'a.png', caption: 'a picture', previewWidth: 320, textAlignment: 'right' } },
  { type: 'video', props: { url: 'https://cdn.example/b.mp4', name: 'b.mp4', caption: 'a video', previewWidth: 480, textAlignment: 'left' } },
  { type: 'audio', props: { url: 'https://cdn.example/c.mp3', name: 'c.mp3', caption: 'a sound' } },
] as const;

/**
 * Opens an editor on a document.
 * @param doc - The document.
 * @returns The editor.
 */
function openOn(doc: Y.Doc): Editor {
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(doc) });
  const host = document.createElement('div');
  document.body.append(host);
  editor.mount(host);
  mounted.push(editor);
  return editor;
}

/**
 * The media blocks of a document as Yjs holds them.
 * @param parent - Where to look.
 * @returns Their elements, in order.
 */
function mediaIn(parent: Y.XmlFragment): Y.XmlElement[] {
  return parent.toArray().flatMap((child) => {
    if (!(child instanceof Y.XmlElement)) return [];
    return MEDIA.some(({ type }) => type === child.nodeName) ? [child] : mediaIn(child);
  });
}

/**
 * A document of a line, the media and a line, stored with `showPreview` on
 * every medium.
 * @param shown - The value stored.
 * @returns It, as another browser reads it from storage.
 */
function stored(shown: boolean): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, encodeInitialSpaceContent('document'));
  const writer = openOn(doc);
  writer.replaceBlocks(writer.document, [{ type: 'paragraph', content: 'above' }, ...MEDIA, { type: 'paragraph', content: 'below' }] as never);
  mounted.splice(0).forEach((editor) => {
    editor.unmount();
  });
  const media = mediaIn(documentBodyFragment(doc));
  expect(media.map((element) => element.nodeName)).toEqual(['image', 'video', 'audio']);
  // Yjs types an element's attributes as strings; the body stores what the block holds.
  media.forEach((element) => {
    element.setAttribute('showPreview', shown as never);
  });
  const read = new Y.Doc();
  Y.applyUpdate(read, Y.encodeStateAsUpdate(doc));
  return read;
}

/**
 * What an editor shows of the document.
 * @param editor - The editor.
 * @returns Each block's type and props.
 */
function shown(editor: Editor): { type: string; props: Record<string, unknown>; id: string }[] {
  return editor.document as never;
}

it.each([true, false])('opens, is edited and keeps every block and its other attributes (stored as %s)', (value) => {
  const doc = stored(value);
  const ids = mediaIn(documentBodyFragment(doc)).map((element) => (element.parent as Y.XmlElement).getAttribute('id'));

  const editor = openOn(doc);

  expect(shown(editor).map((block) => block.type)).toEqual(['paragraph', 'image', 'video', 'audio', 'paragraph']);
  const check = (): void => {
    expect(shown(editor).slice(1, 4)).toMatchObject(MEDIA);
    expect(shown(editor).slice(1, 4).map((block) => block.id)).toEqual(ids);
    const kept = mediaIn(documentBodyFragment(doc)).map((element) => ({ type: element.nodeName, props: element.getAttributes() }));
    expect(kept).toMatchObject(MEDIA);
  };
  check();

  // A word typed above them, then one of the media itself changed.
  const view = editor.prosemirrorView!;
  view.dispatch(view.state.tr.insertText('!', positionOf(editor, 'above', 5)));
  check();
  expect(documentBodyFragment(doc).toString()).toContain('above!');

  editor.updateBlock(shown(editor)[1]!.id, { props: { name: 'renamed.png' } } as never);

  expect(shown(editor).map((block) => block.type)).toEqual(['paragraph', 'image', 'video', 'audio', 'paragraph']);
  expect(shown(editor)[1]!.props).toMatchObject({ ...MEDIA[0].props, name: 'renamed.png' });
  expect(mediaIn(documentBodyFragment(doc))[0]!.getAttributes()).toMatchObject({ ...MEDIA[0].props, name: 'renamed.png' });
});
