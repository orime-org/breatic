// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, within } from '@testing-library/react';
import type * as React from 'react';
import { Editor } from '@tiptap/core';
import { Collaboration } from '@tiptap/extension-collaboration';
import { Document } from '@tiptap/extension-document';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Text } from '@tiptap/extension-text';
import { TextSelection } from '@tiptap/pm/state';
import { EditorContent, ReactRenderer, useEditor } from '@tiptap/react';
import { SuggestionPluginKey } from '@tiptap/suggestion';
import * as Y from 'yjs';

import { setLocale } from '@breatic/shared';
import {
  MENTION_KIND_ATTR,
  MENTION_THUMBNAIL_ATTR,
  ReferenceMention,
  referenceFullscreen,
  referenceMentionContent,
  serializePromptText,
  stripForeignReferenceChips,
} from '@web/spaces/canvas/generate/reference-mention';
import { makeReferenceSuggestion } from '@web/spaces/canvas/generate/reference-mention-suggestion';
import {
  MACHINE_EDIT_META,
  dispatchMachineEdit,
  wasLastChangeLocalUserInput,
} from '@web/features/reference-mention/reference-mention-local-input';
import { REFERENCE_MENTION_NODE } from '@web/features/reference-mention/mention-node';
import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import { freshScene } from '@web/spaces/canvas/pose/pose-figure';
import { poseWords } from '@web/spaces/canvas/pose/pose-words';
import { resetPreviewRecords } from '@web/lib/preview-src';
import { CASE_NAMES, CASE_SEARCHES } from '@web/test-utils/case-search';
import { ownDirection } from '@web/test-utils/own-direction';
import { rowBoxWith, sidesTurnedByWords } from '@web/test-utils/__tests__/own-direction-layout';

/**
 * Mounts a bare editor carrying the ReferenceMention extension configured with
 * the `@` suggestion.
 * @returns The editor.
 */
function makeEditor(): Editor {
  return new Editor({
    element: document.createElement('div'),
    extensions: [
      Document,
      Paragraph,
      Text,
      ReferenceMention.configure({
        suggestion: makeReferenceSuggestion({
          getPool: () => [],
          emptyLabel: 'No references',
        }),
      }),
    ],
  });
}

describe('ReferenceMention — @ suggestion wiring', () => {
  it('installs the @tiptap/suggestion ProseMirror plugin (so typing @ fires the picker)', () => {
    const editor = makeEditor();
    try {
      // The custom node stores the suggestion option; it must also INSTALL the
      // Suggestion plugin (addProseMirrorPlugins). Without it, typing `@` does
      // nothing — the popup never opens. A live plugin state proves it is wired.
      expect(SuggestionPluginKey.getState(editor.state)).toBeDefined();
    } finally {
      editor.destroy();
    }
  });

  it('registers the referenceMention node in the editor schema', () => {
    const editor = makeEditor();
    try {
      expect(editor.schema.nodes.referenceMention).toBeDefined();
    } finally {
      editor.destroy();
    }
  });

  it('triggers @ after ANY character, not only after a space (allowedPrefixes null)', () => {
    // @tiptap/suggestion defaults allowedPrefixes to [" "], so `@` only fires
    // when preceded by a space or at block start — typing `text@` (e.g. CJK
    // "额@") would NOT open the picker. Setting null lets `@` trigger anywhere.
    const suggestion = makeReferenceSuggestion({
      getPool: () => [],
      emptyLabel: 'No references',
      getUsabilityContext: () => ({
        referenceKinds: ['image'],
        takesPrompt: true,
      }),
    });
    expect(suggestion.allowedPrefixes).toBeNull();
  });

  // Connection rules (spec §9.1): new audio/video wires into an image node are
  // rejected at the wire level, but LEGACY edges created before the rules may
  // still exist in old documents. The @ picker must not offer a reference that
  // can never satisfy image generation (the adversarial dead-end: pick an
  // audio ref → execute reports "no source image"). The rail still shows the
  // legacy row so the user can see and remove it.
  it('filters type-incompatible legacy references out of the @ picker (image target keeps image/text)', () => {
    const pool = [
      {
        refId: 'e1',
        sourceNodeId: 'a',
        sourceNodeType: 'image',
        sourceNodeName: 'Pic',
      },
      {
        refId: 'e2',
        sourceNodeId: 'b',
        sourceNodeType: 'text',
        sourceNodeName: 'Note',
      },
      {
        refId: 'e3',
        sourceNodeId: 'c',
        sourceNodeType: 'audio',
        sourceNodeName: 'Song',
      },
      {
        refId: 'e4',
        sourceNodeId: 'd',
        sourceNodeType: 'video',
        sourceNodeName: 'Clip',
      },
    ];
    const suggestion = makeReferenceSuggestion({
      getPool: () =>
        pool as unknown as ReturnType<
          Parameters<typeof makeReferenceSuggestion>[0]['getPool']
        >,
      emptyLabel: 'No references',
      // The image panel in image-to-image: it reads the pool, and images are
      // what it reads. Stating the mode is what #1945 changed — the verdict
      // did not. The picker now asks the same predicate as the rail's insert
      // button, so a row offered here is a row the rail would insert.
      getUsabilityContext: () => ({
        referenceKinds: ['image'],
        takesPrompt: true,
      }),
    });
    const items = (
      suggestion.items as unknown as (input: {
        query: string;
      }) => { refId: string }[]
    )({ query: '' });
    expect(items.map((i) => i.refId)).toEqual(['e1', 'e2']);
  });

  it.each(CASE_SEARCHES)('ignores case as the interface language %s does: typing %s', (locale, typed, found) => {
    setLocale(locale);
    const pool = CASE_NAMES.map((name) => ({ refId: name, sourceNodeId: name, sourceNodeType: 'text', sourceNodeName: name }));
    const suggestion = makeReferenceSuggestion({
      getPool: () => pool as unknown as ReferenceRailItem[],
      emptyLabel: 'No references',
    });
    const items = (suggestion.items as unknown as (input: { query: string }) => ReferenceRailItem[])({ query: typed });
    expect(items.map((i) => i.refId)).toEqual(found);
  });

  // t2i ignores source images, so the `@` picker must not offer image refs
  // (user 2026-07-18) — with only images in the pool the picker never opens.
  // Text refs still feed the prompt in t2i, so they stay.
  it('excludes image references from the @ picker when the mode takes none (t2i), keeping text', () => {
    const pool = [
      { refId: 'e1', sourceNodeId: 'a', sourceNodeType: 'image', sourceNodeName: 'Pic' },
      { refId: 'e2', sourceNodeId: 'b', sourceNodeType: 'text', sourceNodeName: 'Note' },
    ];
    const suggestion = makeReferenceSuggestion({
      getPool: () =>
        pool as unknown as ReturnType<
          Parameters<typeof makeReferenceSuggestion>[0]['getPool']
        >,
      emptyLabel: 'No references',
      getUsabilityContext: () => ({
        referenceKinds: [],
        takesPrompt: true,
      }),
    });
    const items = (
      suggestion.items as unknown as (input: {
        query: string;
      }) => { refId: string }[]
    )({ query: '' });
    expect(items.map((i) => i.refId)).toEqual(['e2']);
  });
});

// #1824 consumer ④: the inserted `@` chip carries a video reference's COVER
// frame as its thumbnail attr (the pool derives thumbnail = coverUrl for a
// video — derive-references.thumbnailOf), so the chip renders the cover as its
// <img> (same attr → img path the dropdown ⑥ render-tests). A coverless video
// carries a null thumbnail → the chip shows its modality icon, never a broken
// <img> fed the raw video URL (#1821).
describe('referenceMentionContent — video chip thumbnail attr (#1824 consumer ④)', () => {
  it('copies a video source cover into the chip thumbnail attr', () => {
    const attrs = referenceMentionContent({
      refId: 'v->me',
      sourceNodeId: 'v',
      sourceNodeType: 'video',
      sourceNodeName: 'Clip',
      thumbnail: 'https://cdn/clip-cover.jpg',
    }).attrs;
    expect(attrs[MENTION_THUMBNAIL_ATTR]).toBe('https://cdn/clip-cover.jpg');
    expect(attrs[MENTION_KIND_ATTR]).toBe('video');
  });

  it('leaves the thumbnail attr null for a coverless video (chip shows the modality icon)', () => {
    const attrs = referenceMentionContent({
      refId: 'v->me',
      sourceNodeId: 'v',
      sourceNodeType: 'video',
      sourceNodeName: 'Clip',
    }).attrs;
    expect(attrs[MENTION_THUMBNAIL_ATTR]).toBeNull();
    expect(attrs[MENTION_KIND_ATTR]).toBe('video');
  });
});

// I3 (batch-5, user 2026-07-12) once hid the popup at zero matches so that
// typing `@` as ordinary text was never interrupted by an empty box. He
// withdrew that in #1952 ("那个事情其实有点苛刻了"): the popup always appears
// and SAYS which of the two situations it is in. A user who wants a literal
// `@` can ignore it. What survives from I3 is the other half — the list is
// computed from the LIVE pool, never from what the plugin hands us.
describe('makeReferenceSuggestion — the popup shows what the LIVE pool matches', () => {
  const row: ReferenceRailItem = {
    refId: 'a->me',
    sourceNodeId: 'a',
    sourceNodeType: 'image',
    sourceNodeName: 'Pic',
    thumbnail: 'a.png',
  };

  type RenderHandlers = ReturnType<
    NonNullable<ReturnType<typeof makeReferenceSuggestion>['render']>
  >;
  type StartProps = Parameters<NonNullable<RenderHandlers['onStart']>>[0];

  /**
   * Builds a minimal SuggestionProps for driving the render() handlers.
   * @param items - The current suggestion items.
   * @param editor - The host editor.
   * @returns A props object cast to the suggestion props shape.
   */
  function props(items: ReferenceRailItem[], editor: Editor): StartProps {
    return {
      editor,
      items,
      command: vi.fn(),
      clientRect: () => new DOMRect(0, 0, 10, 10),
      query: '',
      text: '',
      range: { from: 0, to: 0 },
      decorationNode: null,
    } as unknown as StartProps;
  }

  it('on outside-click HIDES the popup but keeps the suggestion alive so re-typing re-shows it (B2)', () => {
    const suggestion = makeReferenceSuggestion({
      getPool: () => [row],
      emptyLabel: 'No references',
      getUsabilityContext: () => ({
        referenceKinds: ['image'],
        takesPrompt: true,
      }),
      // Driving onStart/onUpdate by hand has no real transaction to advance the
      // tracker plugin, so inject the local-keystroke signal these tests model
      // (the popup opens because the user typed `@`).
      isLocalUserInput: () => true,
    });
    const render = suggestion.render;
    if (!render) throw new Error('render missing');
    const handlers = render();
    const editor = makeEditor();
    const before = new Set(Array.from(document.body.children));
    try {
      handlers.onStart?.(props([row], editor));
      const el = Array.from(document.body.children).find(
        (c) => !before.has(c),
      ) as HTMLElement;
      expect(el.style.display).toBe(''); // shown while typing @I
      // Blur / click a panel control: a capture-phase pointerdown outside the
      // popup AND the editor. It must HIDE the popup, NOT remove it (that would
      // mean exitSuggestion killed the range → the picker never comes back until
      // the editor remounts — the B2 bug).
      document.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true }),
      );
      expect(el.style.display).toBe('none'); // hidden
      expect(document.body.contains(el)).toBe(true); // NOT removed → still alive
      // Continuing to type (onUpdate) re-shows it — the plugin stayed alive.
      // (Re-showing on a caret placement BACK into the range, without a
      // keystroke, is Change 2's Consumer A / B — covered by its own tests;
      // the old bare-focus re-show was removed in v3, Gate-1 killed the timer.)
      handlers.onUpdate?.(props([row], editor));
      expect(el.style.display).toBe('');
    } finally {
      handlers.onExit?.(props([], editor));
      editor.destroy();
    }
  });

  it('推给列表的内容跟着活池子走，不是插件递来的那份', () => {
    // 可见性这一半随 I3 一起没了（#1952：零匹配也显示，并说一句话），但内容
    // 这一半仍然成立：@tiptap/suggestion 的 onStart 和每次变更的第一次
    // onUpdate 都递一个空的 `props.items`，真行要等后面一次 onUpdate 才到，
    // 所以每条路都自己从 `getPool` 算。
    let pool: ReferenceRailItem[] = [];
    const suggestion = makeReferenceSuggestion({
      getPool: () => pool,
      emptyLabel: 'No references',
      getUsabilityContext: () => ({
        referenceKinds: ['image'],
        takesPrompt: true,
      }),
      isLocalUserInput: () => true,
    });
    const render = suggestion.render;
    if (!render) throw new Error('render missing');
    const handlers = render();
    const editor = makeEditor();
    const updateSpy = vi.spyOn(ReactRenderer.prototype, 'updateProps');
    const pushed = (): ReferenceRailItem[] | undefined =>
      updateSpy.mock.calls.at(-1)?.[0]?.items as ReferenceRailItem[] | undefined;
    try {
      handlers.onStart?.(props([], editor));
      pool = [row];
      handlers.onUpdate?.(props([], editor));
      expect(pushed()?.map((r) => r.sourceNodeId)).toEqual(['a']);
      pool = [];
      handlers.onUpdate?.(props([], editor));
      expect(pushed()).toEqual([]);
    } finally {
      updateSpy.mockRestore();
      handlers.onExit?.(props([], editor));
      editor.destroy();
    }
  });
});

// #1799 / #1800: an ACTIVE `@` popup can be HIDDEN (clicking a panel control —
// e.g. the mode toggle — hides it via the outside-click handler, B2) and then
// RE-SHOWN on refocus. The re-show must recompute its list from the LIVE pool +
// LIVE mode, because @tiptap/suggestion only re-runs items() on a query / range
// change — and a mode toggle lives on the canvas node, not the prompt doc, so it
// is neither. Without the recompute the re-shown popup kept the pre-toggle list:
// t2i's text-only rows after switching to i2i (#1799), and never the image rows
// i2i should offer (#1800).
describe('makeReferenceSuggestion — refocus re-show recomputes for the live mode (#1799/#1800)', () => {
  const textRow: ReferenceRailItem = {
    refId: 't->me',
    sourceNodeId: 't',
    sourceNodeType: 'text',
    sourceNodeName: 'Note',
    textContent: 'hi',
  };
  const imageRow: ReferenceRailItem = {
    refId: 'i->me',
    sourceNodeId: 'i',
    sourceNodeType: 'image',
    sourceNodeName: 'Pic',
    thumbnail: 'i.png',
  };

  type RenderHandlers = ReturnType<
    NonNullable<ReturnType<typeof makeReferenceSuggestion>['render']>
  >;
  type StartProps = Parameters<NonNullable<RenderHandlers['onStart']>>[0];

  /**
   * Builds a minimal SuggestionProps for driving the render() handlers.
   * @param items - The current suggestion items.
   * @param editor - The host editor.
   * @returns A props object cast to the suggestion props shape.
   */
  function props(items: ReferenceRailItem[], editor: Editor): StartProps {
    return {
      editor,
      items,
      command: vi.fn(),
      clientRect: () => new DOMRect(0, 0, 10, 10),
      query: '',
      text: '',
      range: { from: 0, to: 0 },
      decorationNode: null,
    } as unknown as StartProps;
  }

  it('offers image rows in i2i but only text in t2i (items filter)', () => {
    const pool = [textRow, imageRow];
    const ids = (hideImages: boolean): string[] => {
      const s = makeReferenceSuggestion({
        getPool: () => pool,
        emptyLabel: 'No references',
        getUsabilityContext: () => ({
          referenceKinds: hideImages ? [] : ['image'],
          takesPrompt: true,
        }),
      });
      return (
        (s.items?.({
          query: '',
          editor: undefined as unknown as Editor,
          // The suggestion plugin now hands `items()` an AbortSignal so an
          // async resolver can bail when the query moves on. Ours resolves
          // synchronously from the live pool and ignores it — the signal is
          // here only because the call signature requires one.
          signal: new AbortController().signal,
        }) ?? []) as ReferenceRailItem[]
      )
        .map((r) => r.sourceNodeId)
        .sort();
    };
    // t2i drops every image; i2i offers all.
    expect(ids(true)).toEqual(['t']);
    expect(ids(false)).toEqual(['i', 't']);
  });

  it('recomputes the re-shown list for the live mode when the caret is placed back (image appears after t2i→i2i, #1799/#1800 via Change 2)', async () => {
    let hideImages = true; // start in t2i
    const suggestion = makeReferenceSuggestion({
      getPool: () => [textRow, imageRow],
      emptyLabel: 'No references',
      getUsabilityContext: () => ({
        referenceKinds: hideImages ? [] : ['image'],
        takesPrompt: true,
      }),
      isLocalUserInput: () => true, // the manually-dispatched caret tr is local
    });
    const render = suggestion.render;
    if (!render) throw new Error('render missing');
    const handlers = render();
    // The editor's OWN suggestion plugin activates on the `@` so Change 2's
    // Consumer A can read st.active from the settled plugin state.
    const editor = makeEditor();
    editor.commands.insertContent('@');
    // Capture the items pushed into the popup list: ReactRenderer only mounts its
    // React subtree through an EditorContent host (absent in this bare editor), so
    // the rendered options never reach the DOM — assert on the props instead.
    const updateSpy = vi.spyOn(ReactRenderer.prototype, 'updateProps');
    try {
      // t2i: the plugin computed items() → text row only (images excluded).
      handlers.onStart?.(props([textRow], editor));
      // Click the mode toggle (a control outside the editor) → hides the popup.
      document.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true }),
      );
      // Switch to i2i, then place the caret back into the `@` range: a LOCAL
      // selection-only transaction drives Consumer A → re-show recomputes from
      // the live pool + mode (the mechanism replacing the old bare-focus re-show).
      hideImages = false;
      updateSpy.mockClear();
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, editor.state.selection.from),
        ),
      );
      // The re-show pushed a FRESH list reflecting i2i: image now offered.
      // Filter to the call carrying OUR injected pool (the editor's own empty-pool
      // suggestion also updates — a different, empty push).
      const pushedI2i = updateSpy.mock.calls
        .map((c) => c[0]?.items as ReferenceRailItem[] | undefined)
        .some(
          (items) =>
            items != null &&
            [...items].map((r) => r.sourceNodeId).sort().join(',') ===
              'i,t',
        );
      expect(pushedI2i).toBe(true);
      await new Promise((r) => setTimeout(r, 10)); // let the editor's own session settle
    } finally {
      updateSpy.mockRestore();
      handlers.onExit?.(props([], editor));
      editor.destroy();
    }
  });
});

// Collaboration residuals (#1802): the `@` popup's VISIBILITY must be driven
// only by the LOCAL user's intent — a remote collaborator editing the shared
// prompt / node must refresh the list CONTENT but never resurrect a popup the
// user dismissed nor leave a visible popup stale.
describe('makeReferenceSuggestion — collaboration residuals (#1802)', () => {
  const textRow: ReferenceRailItem = {
    refId: 't->me',
    sourceNodeId: 't',
    sourceNodeType: 'text',
    sourceNodeName: 'Note',
    textContent: 'hi',
  };
  const imageRow: ReferenceRailItem = {
    refId: 'i->me',
    sourceNodeId: 'i',
    sourceNodeType: 'image',
    sourceNodeName: 'Pic',
    thumbnail: 'i.png',
  };

  type RenderHandlers = ReturnType<
    NonNullable<ReturnType<typeof makeReferenceSuggestion>['render']>
  >;
  type StartProps = Parameters<NonNullable<RenderHandlers['onStart']>>[0];
  function props(items: ReferenceRailItem[], editor: Editor): StartProps {
    return {
      editor,
      items,
      command: vi.fn(),
      clientRect: () => new DOMRect(0, 0, 10, 10),
      query: '',
      text: '',
      range: { from: 0, to: 0 },
      decorationNode: null,
    } as unknown as StartProps;
  }

  it('residual 1: a remote edit refreshes content but does NOT resurrect a dismissed popup; a local edit does', () => {
    let remote = false;
    const suggestion = makeReferenceSuggestion({
      getPool: () => [textRow],
      emptyLabel: 'No references',
      getUsabilityContext: () => ({
        referenceKinds: ['image'],
        takesPrompt: true,
      }),
      // `remote` models whether the edit was a remote peer's; the popup's
      // visibility hook is now the POSITIVE "was it a local user keystroke",
      // so inject its negation (a remote edit is not a local keystroke).
      isLocalUserInput: () => !remote,
    });
    const render = suggestion.render;
    if (!render) throw new Error('render missing');
    const handlers = render();
    const editor = makeEditor();
    const before = new Set(Array.from(document.body.children));
    const updateSpy = vi.spyOn(ReactRenderer.prototype, 'updateProps');
    try {
      handlers.onStart?.(props([textRow], editor));
      const el = Array.from(document.body.children).find(
        (c) => !before.has(c),
      ) as HTMLElement;
      expect(el.style.display).toBe(''); // shown on the fresh `@`
      // User dismisses it (clicks a panel control outside the editor + popup).
      document.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true }),
      );
      expect(el.style.display).toBe('none'); // hidden + dismissed
      // A REMOTE collaborator inserts before the `@` → the range shifts → onUpdate
      // fires. It must refresh CONTENT but leave the dismissed popup hidden.
      remote = true;
      updateSpy.mockClear();
      handlers.onUpdate?.(props([textRow], editor));
      expect(el.style.display).toBe('none'); // STILL hidden (residual 1 fixed)
      expect(updateSpy).toHaveBeenCalled(); // but content WAS refreshed
      // A LOCAL edit (the user re-engaging by typing) DOES re-show it.
      remote = false;
      handlers.onUpdate?.(props([textRow], editor));
      expect(el.style.display).toBe(''); // shown again
    } finally {
      updateSpy.mockRestore();
      handlers.onExit?.(props([], editor));
      editor.destroy();
    }
  });

  it('residual 1: a NON-LOCAL onStart does not pop a popup the user never opened', () => {
    // onStart can be reached without any local intent behind it — a peer's edit
    // or a machine-derived cascade can put an `@` in range. Only a LOCAL start
    // shows the picker.
    let remote = false;
    const suggestion = makeReferenceSuggestion({
      getPool: () => [textRow],
      emptyLabel: 'No references',
      getUsabilityContext: () => ({
        referenceKinds: ['image'],
        takesPrompt: true,
      }),
      // `remote` models whether the edit was a remote peer's; the popup's
      // visibility hook is now the POSITIVE "was it a local user keystroke",
      // so inject its negation (a remote edit is not a local keystroke).
      isLocalUserInput: () => !remote,
    });
    const render = suggestion.render;
    if (!render) throw new Error('render missing');
    const handlers = render();
    const editor = makeEditor();
    const before = new Set(Array.from(document.body.children));
    try {
      remote = true; // the start is driven by a remote peer's edit
      handlers.onStart?.(props([textRow], editor));
      const el = Array.from(document.body.children).find(
        (c) => !before.has(c),
      ) as HTMLElement;
      expect(el.style.display).toBe('none'); // NOT shown — a peer didn't open it
      // A subsequent LOCAL edit is the user re-engaging → shows.
      remote = false;
      handlers.onUpdate?.(props([textRow], editor));
      expect(el.style.display).toBe('');
    } finally {
      handlers.onExit?.(props([], editor));
      editor.destroy();
    }
  });

  it('residual 2: refreshRef recomputes a VISIBLE popup from the live pool, and no-ops while hidden', () => {
    let pool: ReferenceRailItem[] = [textRow];
    const refreshRef: { current: (() => void) | null } = { current: null };
    const suggestion = makeReferenceSuggestion({
      getPool: () => pool,
      emptyLabel: 'No references',
      getUsabilityContext: () => ({
        referenceKinds: ['image'],
        takesPrompt: true,
      }),
      refreshRef,
      isLocalUserInput: () => true, // manual driving models a local `@` keystroke
    });
    const render = suggestion.render;
    if (!render) throw new Error('render missing');
    const handlers = render();
    const editor = makeEditor();
    const updateSpy = vi.spyOn(ReactRenderer.prototype, 'updateProps');
    try {
      handlers.onStart?.(props([textRow], editor));
      expect(typeof refreshRef.current).toBe('function'); // registered while open
      // A remote pool change lands (the pool getter now returns an image too).
      // refresh() recomputes from the LIVE pool → pushes the image row too.
      pool = [textRow, imageRow];
      updateSpy.mockClear();
      refreshRef.current?.();
      const pushed = updateSpy.mock.calls.at(-1)?.[0]?.items as
        | ReferenceRailItem[]
        | undefined;
      expect(pushed?.map((r) => r.sourceNodeId).sort()).toEqual(['i', 't']);
      // Hidden popup → refresh no-ops (nothing to refresh).
      document.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true }),
      );
      updateSpy.mockClear();
      refreshRef.current?.();
      expect(updateSpy).not.toHaveBeenCalled();
      // onExit clears the handle so a later prop change never pokes a dead popup.
      handlers.onExit?.(props([], editor));
      expect(refreshRef.current).toBeNull();
    } finally {
      updateSpy.mockRestore();
      editor.destroy();
    }
  });

  // The visibility discriminator is now a POSITIVE per-transaction "was the last
  // doc change a local user keystroke", not the old reverse-inference "not
  // remote" — which the round-4 adversarial pass broke: a LOCAL machine-derived
  // cascade-clear and a whitespace-normalizer follow-up both read as "not
  // remote" and wrongly resurrected a dismissed popup. These exercise the real
  // tracker plugin the ReferenceMention node installs.
  /**
   * Builds a collaborative editor carrying the ReferenceMention extension (which
   * installs the local-user-input tracker plugin) bound to a Y.Doc fragment.
   * @param doc - The backing Y.Doc.
   * @returns The editor.
   */
  function makeCollabEditor(doc: Y.Doc, pool: ReferenceRailItem[] = []): Editor {
    return new Editor({
      // Mounted view: tests that place a caret inside an @ match make the
      // editor's OWN suggestion plugin fire its async onStart, which reads
      // editor.view.dom — an element-less editor throws there as an unhandled
      // rejection after the test ends.
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        Collaboration.configure({ fragment: doc.getXmlFragment('prompt') }),
        ReferenceMention.configure({
          suggestion: makeReferenceSuggestion({
            getPool: () => pool,
            emptyLabel: 'No references',
          }),
        }),
      ],
    });
  }

  it('flags a local keystroke true and a remote peer apply false', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const editorA = makeCollabEditor(docA);
    const editorB = makeCollabEditor(docB);
    try {
      editorA.commands.insertContent('local');
      expect(wasLastChangeLocalUserInput(editorA)).toBe(true);
      // B types, then B's state syncs into A → y-prosemirror applies it as a
      // remote change (tagged with the y-sync plugin key's meta).
      editorB.commands.insertContent('peer');
      Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));
      expect(wasLastChangeLocalUserInput(editorA)).toBe(false);
    } finally {
      editorA.destroy();
      editorB.destroy();
    }
  });

  it('flags a MACHINE-derived local dispatch false (round-4: an edge-driven cascade-clear before an @ looked local)', () => {
    const docA = new Y.Doc();
    const editorA = makeCollabEditor(docA);
    try {
      editorA.commands.insertContent('seed');
      expect(wasLastChangeLocalUserInput(editorA)).toBe(true);
      // The edge-driven cascade-clear dispatches a LOCAL tr tagged
      // MACHINE_EDIT_META — it changes the doc but is not a keystroke. The old
      // "not remote" test wrongly counted it as local and resurrected the popup.
      const tr = editorA.state.tr.insertText('!', 1);
      tr.setMeta(MACHINE_EDIT_META, true);
      editorA.view.dispatch(tr);
      expect(wasLastChangeLocalUserInput(editorA)).toBe(false);
    } finally {
      editorA.destroy();
    }
  });

  it('a follow-up appendedTransaction does not override the root judgment (round-4: a whitespace-normalizer after a remote edit stayed non-local)', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const editorA = makeCollabEditor(docA);
    const editorB = makeCollabEditor(docB);
    try {
      editorB.commands.insertContent('peer');
      Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));
      expect(wasLastChangeLocalUserInput(editorA)).toBe(false);
      // A machine follow-up appended by another plugin's appendTransaction rides
      // WITH that remote root (ProseMirror tags it `appendedTransaction`). It must
      // not flip the judgment back to local — the settled-state hole round 4 found.
      const followUp = editorA.state.tr.insertText('x', 1);
      followUp.setMeta('appendedTransaction', editorA.state.tr);
      editorA.view.dispatch(followUp);
      expect(wasLastChangeLocalUserInput(editorA)).toBe(false);
    } finally {
      editorA.destroy();
      editorB.destroy();
    }
  });

  it('a local yUndo is not a keystroke (undo does not re-show a dismissed popup)', () => {
    const docA = new Y.Doc();
    const editorA = makeCollabEditor(docA);
    try {
      editorA.commands.insertContent('typed');
      expect(wasLastChangeLocalUserInput(editorA)).toBe(true);
      editorA.commands.undo(); // yUndo — carries the y-sync key's meta, not a keystroke
      expect(wasLastChangeLocalUserInput(editorA)).toBe(false);
    } finally {
      editorA.destroy();
    }
  });

  it('end-to-end: a machine-derived transaction through the REAL tracker keeps a dismissed popup hidden, and a real keystroke re-shows it (round-6 test-gap)', () => {
    // Drives the WHOLE chain with NO injected isLocalUserInput: a machine-tagged
    // dispatch advances the real tracker plugin, and the suggestion's onUpdate
    // reads it via the default wasLastChangeLocalUserInput. A wiring break (onUpdate
    // reading the wrong predicate, or the tracker mis-judging the machine tr) fails
    // HERE — where the split "gating given a signal" and "tracker return value"
    // tests would each still pass.
    const docA = new Y.Doc();
    const editor = makeCollabEditor(docA);
    const suggestion = makeReferenceSuggestion({
      getPool: () => [textRow],
      emptyLabel: 'No references',
    }); // no isLocalUserInput → the real tracker drives visibility
    const render = suggestion.render;
    if (!render) throw new Error('render missing');
    const handlers = render();
    const before = new Set(Array.from(document.body.children));
    try {
      // A local keystroke advances the tracker to "local" → onStart shows.
      editor.commands.insertContent('a');
      handlers.onStart?.(props([textRow], editor));
      const el = Array.from(document.body.children).find(
        (c) => !before.has(c),
      ) as HTMLElement;
      expect(el.style.display).toBe('');
      // User dismisses (clicks a panel control outside).
      document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      expect(el.style.display).toBe('none');
      // The edge-driven cascade-clear: a machine-tagged local dispatch shifting
      // the range → onUpdate. Through the REAL tracker it reads non-local, so the
      // dismissed popup stays hidden (content still refreshes).
      const machineTr = editor.state.tr.insertText('x', 1);
      machineTr.setMeta(MACHINE_EDIT_META, true);
      editor.view.dispatch(machineTr);
      handlers.onUpdate?.(props([textRow], editor));
      expect(el.style.display).toBe('none'); // still hidden — end-to-end
      // A genuine local keystroke DOES re-show it (proves it is not latched hidden).
      editor.commands.insertContent('b');
      handlers.onUpdate?.(props([textRow], editor));
      expect(el.style.display).toBe('');
    } finally {
      handlers.onExit?.(props([], editor));
      editor.destroy();
    }
  });

  it('a real caret appendWhitespace follow-up rides with (does not override) a non-local root (round-6 test-gap: guard vs a genuine PM append)', () => {
    // Machine-INSERT a BARE chip (no flanking spaces) so the caret plugin's
    // appendTransaction (appendWhitespace) FIRES on THIS editor to restore the
    // invariant — a genuine PM-tagged appendedTransaction. The machine root is
    // non-local; the guard must keep the appended local space-insert from flipping
    // the judgment to "user typed". (The earlier version synced a chip that peer B
    // had ALREADY spaced, so no append ran on A — a false guard that round 7
    // caught: the space came from the CRDT, not an append.)
    const editor = makeCollabEditor(new Y.Doc());
    try {
      const chip = editor.schema.nodeFromJSON(referenceMentionContent(imageRow));
      const tr = editor.state.tr.insert(1, chip);
      dispatchMachineEdit(editor.view, tr);
      // The whitespace normalizer ran HERE (bare chip → flanking spaces added),
      // proving a real appended transaction was applied — not a synced no-op.
      expect(editor.getText()).toContain(' ');
      // Machine root + real appended space-insert → still non-local: the guard
      // held. Without it the local space-insert append would read as a keystroke.
      expect(wasLastChangeLocalUserInput(editor)).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  it('a local caret placement (selection-only tr) after a remote edit is LOCAL user input (#1805: clicking after an existing @ must show the picker)', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const editorA = makeCollabEditor(docA);
    const editorB = makeCollabEditor(docB);
    try {
      // A peer types (e.g. the `@`); synced into A → non-local.
      editorB.commands.insertContent('peer');
      Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));
      expect(wasLastChangeLocalUserInput(editorA)).toBe(false);
      // The LOCAL user clicks the caret after the @ — a selection-only
      // transaction (pointer/keyboard caret placement IS local input, even
      // though it changes no document content). Real-browser confirmed: the
      // suggestion's onStart fires off exactly such a movement (B clicking
      // into A's @, or the same user after a panel reopen), and treating it
      // as non-local kept the picker hidden.
      const selTr = editorA.state.tr.setSelection(
        TextSelection.create(editorA.state.doc, 1),
      );
      editorA.view.dispatch(selTr);
      expect(wasLastChangeLocalUserInput(editorA)).toBe(true);
    } finally {
      editorA.destroy();
      editorB.destroy();
    }
  });

  it('a machine-tagged selection-only tr is NOT local input (symmetry with machine doc edits)', () => {
    const editor = makeCollabEditor(new Y.Doc());
    try {
      editor.commands.insertContent('peerless');
      // Baseline non-local via a machine doc edit.
      const machineTr = editor.state.tr.insertText('x', 1);
      dispatchMachineEdit(editor.view, machineTr);
      expect(wasLastChangeLocalUserInput(editor)).toBe(false);
      // A machine-derived selection move keeps it non-local too.
      const selTr = editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, 2),
      );
      dispatchMachineEdit(editor.view, selTr);
      expect(wasLastChangeLocalUserInput(editor)).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  it('end-to-end: after a remote edit, a local caret click into the @ range makes onStart SHOW the picker (#1805 repro)', async () => {
    // The real-browser repro: the prompt's @ arrived remotely (peer typed it,
    // or the panel was reopened and the initial y-sync load is non-local).
    // The local user then clicks after the @ → suggestion fires onStart. The
    // caret placement must count as local intent — before the fix the tracker
    // ignored selection-only trs, onStart read non-local, and the popup
    // stayed display:none (options computed but never shown).
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const editorA = makeCollabEditor(docA);
    const editorB = makeCollabEditor(docB);
    const suggestion = makeReferenceSuggestion({
      getPool: () => [textRow],
      emptyLabel: 'No references',
    }); // real tracker drives visibility
    const render = suggestion.render;
    if (!render) throw new Error('render missing');
    const handlers = render();
    try {
      editorB.commands.insertContent('@');
      Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));
      // The local click that lands the caret right after the remote @.
      editorA.view.dispatch(
        editorA.state.tr.setSelection(
          TextSelection.create(editorA.state.doc, 2),
        ),
      );
      // Snapshot the body AFTER the editors' own suggestion sessions mounted
      // their popups. @tiptap/suggestion mounts synchronously on the `@`, so a
      // snapshot taken earlier would make "the first new child of body" one of
      // THEIRS rather than the one the handlers under test are about to create.
      const before = new Set(Array.from(document.body.children));
      handlers.onStart?.(props([textRow], editorA));
      const el = Array.from(document.body.children).find(
        (c) => !before.has(c),
      ) as HTMLElement;
      expect(el.style.display).toBe(''); // SHOWN — the user asked for it
      // Let both editors' OWN async suggestion sessions (B typed an @ with the
      // caret in it; A's caret sits in the synced @) finish their onStart
      // before destroy, so teardown runs their onExit instead of racing it.
      await new Promise((r) => setTimeout(r, 10));
    } finally {
      handlers.onExit?.(props([], editorA));
      editorA.destroy();
      editorB.destroy();
    }
  });

  it('Consumer A (#1805 Change 2): a LOCAL caret-placement transaction re-shows a dismissed popup while the plugin is active in range', async () => {
    // The pure caret-back case: the popup is hidden by an outside-click (plugin
    // stays active), then a LOCAL selection-only transaction lands the caret
    // back in the @ range. The editor.on('transaction') consumer reads the
    // plugin's OWN settled st.active (the single range truth, read AFTER the tr
    // applied — no timer / geometry / heuristic; the v1 focus+timer and v2
    // posAtCoords/500ms designs raced the settle and were killed at Gate 1).
    const editor = makeCollabEditor(new Y.Doc());
    const suggestion = makeReferenceSuggestion({
      getPool: () => [textRow],
      emptyLabel: 'No references',
    });
    const render = suggestion.render;
    if (!render) throw new Error('render missing');
    const handlers = render();
    try {
      // An @ in the doc makes the editor's suggestion plugin ACTIVE with the
      // caret in range → SuggestionPluginKey.getState(...).active is true.
      editor.commands.insertContent('@');
      // Snapshot after the editor's OWN suggestion mounted its popup, so the
      // element found below is the one these handlers create (see the repro
      // test above for why the plugin's own popup is already in the body).
      const before = new Set(Array.from(document.body.children));
      handlers.onStart?.(props([textRow], editor));
      const el = Array.from(document.body.children).find(
        (c) => !before.has(c),
      ) as HTMLElement;
      expect(el.style.display).toBe('');
      // User dismisses via an outside click → hidden, plugin still active.
      document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      expect(el.style.display).toBe('none');
      // A LOCAL caret placement (selection-only tr) keeping the caret in range.
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, editor.state.selection.from),
        ),
      );
      expect(el.style.display).toBe(''); // Consumer A re-showed it
      await new Promise((r) => setTimeout(r, 10)); // let the editor's own session settle
    } finally {
      handlers.onExit?.(props([], editor));
      editor.destroy();
    }
  });

  it('Consumer A (#1805 Change 2): a MACHINE-derived selection tr does NOT re-show a dismissed popup (residual 1 preserved)', async () => {
    const editor = makeCollabEditor(new Y.Doc());
    const suggestion = makeReferenceSuggestion({
      getPool: () => [textRow],
      emptyLabel: 'No references',
    });
    const render = suggestion.render;
    if (!render) throw new Error('render missing');
    const handlers = render();
    try {
      editor.commands.insertContent('@');
      // Snapshot after the editor's own suggestion mounted its popup (see the
      // repro test above) — without this the element found below is the
      // plugin's own, which is hidden anyway, so every assertion here would
      // pass without ever exercising the handlers under test.
      const before = new Set(Array.from(document.body.children));
      handlers.onStart?.(props([textRow], editor));
      const el = Array.from(document.body.children).find(
        (c) => !before.has(c),
      ) as HTMLElement;
      expect(el.style.display).toBe(''); // local open → visible before dismissal
      document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      expect(el.style.display).toBe('none');
      // A MACHINE-derived selection move (dispatchMachineEdit tags it) is NOT the
      // local user re-engaging → the dismissed popup must stay hidden.
      dispatchMachineEdit(
        editor.view,
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, editor.state.selection.from),
        ),
      );
      expect(el.style.display).toBe('none'); // still hidden — residual 1 held
      await new Promise((r) => setTimeout(r, 10));
    } finally {
      handlers.onExit?.(props([], editor));
      editor.destroy();
    }
  });

  it('dispatchMachineEdit tags a machine effect non-local through the real tracker (round-6 test-gap: asserts the tag at its PRODUCER)', () => {
    // The machine-edit tag lives at ONE producer (dispatchMachineEdit); the
    // cascade-clear and chip display sync both dispatch through it. Deleting the
    // MACHINE_EDIT_META tag inside dispatchMachineEdit turns this red — the
    // round-6 gap was that the tag was only ever exercised by the tracker
    // consuming a hand-set meta, never asserted at the producer that emits it.
    const editor = makeCollabEditor(new Y.Doc());
    try {
      editor.commands.insertContent('seed'); // local keystroke → tracker true
      expect(wasLastChangeLocalUserInput(editor)).toBe(true);
      const tr = editor.state.tr.insertText('!', 1);
      dispatchMachineEdit(editor.view, tr);
      expect(wasLastChangeLocalUserInput(editor)).toBe(false); // non-local via producer
    } finally {
      editor.destroy();
    }
  });
});

// Text-chip serialization (spec §9.1, user 2026-07-10): the chip STAYS a chip
// in the editor; only the backend-bound prompt string substitutes a text chip
// with the source text node's CURRENT content. An image chip contributes
// nothing to the string (it feeds the i2i source subset, not the prompt).
describe('serializePromptText — backend prompt string with text-chip substitution', () => {
  const textRef: ReferenceRailItem = {
    refId: 'txt->me',
    sourceNodeId: 'txt',
    sourceNodeType: 'text',
    sourceNodeName: 'Notes',
    textContent: 'a red panda on a bike',
  };
  const imageRef: ReferenceRailItem = {
    refId: 'img->me',
    sourceNodeId: 'img',
    sourceNodeType: 'image',
    sourceNodeName: 'Pic',
    thumbnail: 'x.png',
  };

  /**
   * Mounts an editor and seeds it with `draw` + text chip + image chip.
   * @returns The editor (caller destroys).
   */
  function seededEditor(): Editor {
    const editor = makeEditor();
    editor
      .chain()
      .insertContent('draw ')
      .insertContent(referenceMentionContent(textRef))
      .insertContent(' next to ')
      .insertContent(referenceMentionContent(imageRef))
      .run();
    return editor;
  }

  it('substitutes a text chip with the source node content and drops an image chip', () => {
    const editor = seededEditor();
    try {
      const out = serializePromptText(editor, [textRef, imageRef]);
      // Extra trailing space: the image chip sits at paragraph end, so the
      // whitespace invariant adds a space after it (design 2026-07-13 §8 —
      // chip-flanking spaces enter the serialized string; the execute gate
      // trims, so a whitespace-only prompt stays non-executable).
      expect(out).toBe('draw a red panda on a bike next to  ');
    } finally {
      editor.destroy();
    }
  });

  it('reads the CURRENT pool content (a later edit of the text node lands in the string)', () => {
    const editor = seededEditor();
    try {
      const edited = { ...textRef, textContent: 'a blue whale' };
      expect(serializePromptText(editor, [edited, imageRef])).toBe(
        'draw a blue whale next to  ',
      );
    } finally {
      editor.destroy();
    }
  });

  it('substitutes an empty string for a text chip whose node is empty or no longer in the pool', () => {
    const editor = seededEditor();
    try {
      // Pool row gone (edge removed between report and read) → no content.
      expect(serializePromptText(editor, [imageRef])).toBe(
        'draw  next to  ',
      );
    } finally {
      editor.destroy();
    }
  });

  it('opens with what a pose image means, as the prompt read without an editor does (inner#1827)', () => {
    const editor = seededEditor();
    try {
      const pose = freshScene();
      expect(serializePromptText(editor, [textRef, { ...imageRef, pose }], '\n\n', { img: '@image1' })).toBe(
        `${poseWords(pose, '@image1')}\n\ndraw a red panda on a bike next to @image1 `,
      );
      expect(serializePromptText(editor, [textRef, { ...imageRef, pose }])).toBe('draw a red panda on a bike next to  ');
    } finally {
      editor.destroy();
    }
  });

  it('writes a media chip the way its model reads it, and nothing when it names no way', () => {
    // #2156, design §13.2: the words have to point at the file the model is
    // sent, so the panel hands over each chip's spelling by pool id.
    const editor = seededEditor();
    try {
      expect(serializePromptText(editor, [textRef, imageRef], '\n\n', { img: '@image1' })).toBe(
        'draw a red panda on a bike next to @image1 ',
      );
      expect(serializePromptText(editor, [textRef, imageRef], '\n\n', {})).toBe(
        'draw a red panda on a bike next to  ',
      );
    } finally {
      editor.destroy();
    }
  });

  // The editor's schema has no hard break, so Enter splits a block and that is
  // the only line a user can make. What joins two blocks is therefore what the
  // vendor receives as line structure. Prose reads with a blank line between
  // paragraphs, which is the default the image, video and speech prompts all
  // take; a lyrics box asks for lines and passes a single newline (#1960).
  it('joins two blocks with a blank line, and with whatever it is told instead', () => {
    const editor = makeEditor();
    try {
      editor.chain().insertContent('<p>first</p><p>second</p>').run();
      expect(serializePromptText(editor, [])).toBe('first\n\nsecond');
      expect(serializePromptText(editor, [], '\n')).toBe('first\nsecond');
    } finally {
      editor.destroy();
    }
  });
});

// Cross-node paste (E, user 2026-07-12): copying a chip from node A's prompt
// into node B — which is NOT wired to that source — must drop the chip (a chip
// means "this node references that source"), keeping the surrounding words. A
// chip whose source IS in the target pool (same-node paste) survives.
describe('stripForeignReferenceChips — cross-node paste', () => {
  const chip = (id: string): ReferenceRailItem => ({
    refId: `${id}->x`,
    sourceNodeId: id,
    sourceNodeType: 'image',
    sourceNodeName: id,
    thumbnail: `${id}.png`,
  });

  it('drops chips whose source is not in the target pool, keeps in-pool chips and text', () => {
    const editor = makeEditor();
    try {
      editor
        .chain()
        .insertContent(referenceMentionContent(chip('A')))
        .insertContent('hi')
        .insertContent(referenceMentionContent(chip('B')))
        .run();
      const slice = editor.state.doc.slice(0, editor.state.doc.content.size);
      const stripped = stripForeignReferenceChips(slice, new Set(['A']));
      let chips = 0;
      let text = '';
      stripped.content.descendants((n) => {
        if (n.type.name === REFERENCE_MENTION_NODE) chips += 1;
        if (n.isText) text += n.text ?? '';
        return true;
      });
      expect(chips).toBe(1); // only A (in pool) survives; B (foreign) dropped
      // The chip-flanking whitespace invariant put spaces around A/B in the
      // source doc, so the kept text carries them (design 2026-07-13 §8).
      expect(text).toBe('  hi  '); // surrounding text kept (with invariant spaces)
    } finally {
      editor.destroy();
    }
  });

  it('keeps every chip when all sources are in the pool (same-node paste)', () => {
    const editor = makeEditor();
    try {
      editor
        .chain()
        .insertContent(referenceMentionContent(chip('A')))
        .insertContent(referenceMentionContent(chip('B')))
        .run();
      const slice = editor.state.doc.slice(0, editor.state.doc.content.size);
      const stripped = stripForeignReferenceChips(slice, new Set(['A', 'B']));
      let chips = 0;
      stripped.content.descendants((n) => {
        if (n.type.name === REFERENCE_MENTION_NODE) chips += 1;
        return true;
      });
      expect(chips).toBe(2);
    } finally {
      editor.destroy();
    }
  });

  // The paste pool-membership invariant is MODALITY-AGNOSTIC (design 2026-07-12;
  // batch-5 I6): stripping keys off the REFERENCE_MENTION node type + source id,
  // never the modality, so a foreign TEXT chip is dropped and an in-pool text
  // chip survives exactly like an image chip. This is the paste-side twin of the
  // live-projection invariant the display sync enforces.
  it('drops a foreign TEXT chip and keeps an in-pool text chip (modality-agnostic)', () => {
    const textChip = (id: string): ReferenceRailItem => ({
      refId: `${id}->x`,
      sourceNodeId: id,
      sourceNodeType: 'text',
      sourceNodeName: id,
      textContent: `body of ${id}`,
    });
    const editor = makeEditor();
    try {
      editor
        .chain()
        .insertContent(referenceMentionContent(textChip('T1'))) // in pool
        .insertContent('mid')
        .insertContent(referenceMentionContent(textChip('T2'))) // foreign
        .run();
      const slice = editor.state.doc.slice(0, editor.state.doc.content.size);
      const stripped = stripForeignReferenceChips(slice, new Set(['T1']));
      let chips = 0;
      let text = '';
      stripped.content.descendants((n) => {
        if (n.type.name === REFERENCE_MENTION_NODE) chips += 1;
        if (n.isText) text += n.text ?? '';
        return true;
      });
      expect(chips).toBe(1); // T1 survives, foreign T2 dropped
      expect(text).toBe('  mid  '); // kept text carries the invariant spaces (§8)
    } finally {
      editor.destroy();
    }
  });
});

describe('ReferenceMention chip — the thumbnail shows the stored preview (inner#1320)', () => {
  beforeEach(() => {
    resetPreviewRecords();
  });

  const stored =
    'https://resource-dev.breatic.cc/image/2026-09-30/1_18f58aed-b802-4243-a8ea-02d377de9679.png';
  /**
   * Mounts the editor under EditorContent, which is what renders the chip's NodeView.
   * @returns The editor host.
   */
  function Host(): React.JSX.Element {
    const e = useEditor({
      extensions: [Document, Paragraph, Text, ReferenceMention],
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              referenceMentionContent({
                refId: 'a->me',
                sourceNodeId: 'a',
                sourceNodeType: 'image',
                sourceNodeName: 'Hero',
                thumbnail: stored,
              }),
            ],
          },
        ],
      },
      immediatelyRender: true,
    });
    return <EditorContent editor={e} />;
  }

  it('a stored image chip renders its preview address in the chip thumbnail', async () => {
    render(<Host />);
    const img = await waitFor(() => {
      const found = document.querySelector('.reference-mention img');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(img.getAttribute('src')).toBe(`${stored}.preview.webp`);
  });

  it('cuts the chip\'s name at the end of its own words (inner#2466)', async () => {
    render(<Host />);
    const chip = await waitFor(() => {
      const found = document.querySelector('.reference-mention');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(ownDirection(chip, 'Hero')).toEqual({ dir: 'auto', from: 'Hero' });
  });

  // On the label itself the space follows the label's script, and the words touched the chip's border.
  it('keeps the space at the end of the chip on the chip (inner#2466)', async () => {
    render(<Host />);
    const chip = await waitFor(() => {
      const found = document.querySelector('.reference-mention');
      expect(found).not.toBeNull();
      return found!;
    });
    expect.soft(sidesTurnedByWords(chip)).toEqual([]);
    const spaced = rowBoxWith(within(chip as HTMLElement).getByText('Hero'), /^p[ex]-/);
    expect(spaced !== null && chip.contains(spaced), 'a space at the end of the chip').toBe(true);
  });
});

// inner#1844: a chip's preview shows a thumbnail, but full screen shows the
// source itself, read from the live pool when the card opens.
describe('referenceFullscreen — what a chip opens full screen', () => {
  const base = { refId: 'e', sourceNodeId: 's', sourceNodeName: 'S' } as const;

  it('plays a video reference as a video with its cover as poster', () => {
    expect(
      referenceFullscreen({
        ...base,
        sourceNodeType: 'video',
        thumbnail: '/cover.png',
        mediaUrl: '/clip.mp4',
      }),
    ).toEqual({ kind: 'video', src: '/clip.mp4', poster: '/cover.png' });
  });

  it('shows an image reference at its original address', () => {
    expect(
      referenceFullscreen({
        ...base,
        sourceNodeType: 'image',
        thumbnail: '/thumb.png',
        mediaUrl: '/pic.png',
      }),
    ).toEqual({ kind: 'image', src: '/pic.png' });
  });

  it('offers nothing when the source is not in the pool, has no media, or is not visual', () => {
    expect(referenceFullscreen(undefined)).toBeNull();
    expect(referenceFullscreen({ ...base, sourceNodeType: 'image' })).toBeNull();
    expect(referenceFullscreen({ ...base, sourceNodeType: 'audio', mediaUrl: '/a.mp3' })).toBeNull();
  });
});
