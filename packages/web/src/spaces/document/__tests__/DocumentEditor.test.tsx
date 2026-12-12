// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The editor chrome: the scrolling body, the whole-document entry, the bubble
 * bar. The editor comes from the container, so these tests drive a real one
 * through the real user path — no test-only hooks into the component.
 *
 * ## Where the two viewer tests went
 *
 * Two tests here used to pin that the toolbar's controls were all disabled for
 * a viewer, and that clicking one changed nothing in the shared document. The
 * toolbar is gone, and with it the entry point they named.
 * `selection-bubble-bar.test.tsx` carries that ground now (A7): a viewer never
 * sees the bar at all, so there is no control on that path to click. What was
 * deleted is the tests, not the invariant.
 */

import * as React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import { stubPrototype } from '@web/test-utils/stub-prototype';
import * as Y from 'yjs';
import { TextSelection } from '@tiptap/pm/state';

import { Awareness } from 'y-protocols/awareness';

import { deriveId, documentBodyFragment, type DocumentProposal } from '@breatic/shared';

import { EditRightProvider } from '@web/lib/edit-right';
import { useFollowStore } from '@web/stores/follow';
import { BODY_SCROLLER_CLASS } from '@web/spaces/document/document-body-scroller';
import { DocumentEditor } from '@web/spaces/document/DocumentEditor';
import { requestCommentLocation, selectedThreadsIn } from '@web/spaces/document/document-comment-selection';
import { landedAt, landProposal, type Landed } from '@web/spaces/document/document-proposal-landing';
import type { ProposalLocation } from '@web/spaces/document/document-proposal-location';
import {
  _resetDocumentEditorCacheForTests,
  type DocumentEditorHandle,
} from '@web/spaces/document/document-editor-cache';
import type { FileUploads } from '@web/spaces/document/document-uploads';
import { useDocumentEditor } from '@web/spaces/document/use-document-editor';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';
import { newSpaceDoc } from '@web/data/yjs/__tests__/helpers/fake-collab';

// Collab writes every annotation (inner#2291); this stands in for it.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) =>
  (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal()));

describe('DocumentEditor', () => {
  const NAME = 'project-p/document-chrome';
  let doc: Y.Doc;
  let awareness: Awareness;
  let handle: DocumentEditorHandle;

  /** Builds a valid publication for the chrome's geometry fixture. */
  function publication(at: Landed, proposal: DocumentProposal): ProposalLocation {
    return Object.freeze({ ...at, documentName: NAME, handle, pending: { proposal, action: 'view' as const, order: 0 }, owner: {} });
  }

  /** Gives the existing first block an actual proposal trace for measurement. */
  function writtenLocation(): ProposalLocation {
    const proposalId = '33333333-3333-4333-8333-333333333333';
    const blockId = deriveId(`document-proposal:${proposalId}:0`);
    const view = handle.editor.prosemirrorView!;
    const first = view.state.doc.firstChild!.firstChild!;
    act(() => view.dispatch(view.state.tr.setNodeMarkup(1, undefined, { ...first.attrs, id: blockId })));
    return publication({ how: 'write', blockId }, {
      proposalId, spaceId: 'd1', spaceName: 'Document', kind: 'insert', blockId: null,
      body: 'Output', title: 'Suggestion', heading: '', original: '', blockType: null, lossy: false,
    });
  }

  beforeEach(async () => {
    doc = newSpaceDoc();
    awareness = new Awareness(doc);
    const { result } = renderHook(() =>
      useDocumentEditor({
        doc,
        name: NAME,
        caretProvider: { awareness },
        readWho: () => ({ role: 'editor', viewerId: 'u1' }),
      }),
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    handle = result.current!;
  });

  afterEach(() => {
    _resetDocumentEditorCacheForTests();
    awareness.destroy();
    doc.destroy();
  });

  it('keeps the editor in the body when the user turns read-only while it is open', () => {
    // A role change or an archive refetches the project with the Space open
    // (`use-refresh-on-reauth.ts`), so `readOnly` flips on a mounted body.
    const files: FileUploads = { prepare: () => null };
    const { container, rerender } = render(
      <DocumentEditor handle={handle} files={files} />,
    );
    expect(container.contains(handle.surface)).toBe(true);

    rerender(<DocumentEditor handle={handle} files={files} readOnly />);

    expect(container.contains(handle.surface)).toBe(true);
  });

  it('renders two chrome elements beside each other: the heading outline and the scroller', () => {
    // The top toolbar is gone (task #129). This counts what the shell renders
    // rather than naming test ids the toolbar used to carry — those queries
    // went vacuous the moment it was deleted. Anything new added beside the
    // body turns this red. Two things do NOT: the bubble bar, which only
    // renders while a selection exists, and anything portalled out.
    //
    // The shell holds one row, and the row holds the heading outline
    // (inner#1149) and the scroller; the body and, once the user opens it,
    // the comment panel (#18, A18) sit side by side inside the scroller.
    const { container } = render(<DocumentEditor handle={handle} />);
    const shell = [...container.firstElementChild!.children];
    expect(shell).toHaveLength(1);

    const columns = [...shell[0]!.children];
    expect(columns).toHaveLength(2);
    expect(columns[0]).toHaveAttribute('data-testid', 'doc-outline-column');
    expect(columns[1]).toHaveClass(BODY_SCROLLER_CLASS);
  });

  it('keeps the outline toggle and the whole-document entry in place while following', () => {
    // The follow bar takes its own row above the Space, so nothing in the
    // document steps down for it.
    act(() => useFollowStore.getState().start('u2', 'Li Lei'));
    render(<DocumentEditor handle={handle} />);
    expect(screen.getByTestId('doc-rail-comments').closest('.sticky')).toHaveClass('top-5');
    expect(screen.getByTestId('doc-outline-toggle').parentElement).toHaveClass('pt-5');
    act(() => useFollowStore.getState().reset());
  });

  it('puts the whole-document entry inside the scroller, ahead of the page', () => {
    // Inside, so a wheel over it finds the body the way the browser normally
    // does. Ahead of the page, so it sticks to the top edge while the text
    // scrolls under it.
    render(<DocumentEditor handle={handle} />);
    const viewport = document.querySelector(
      `.${BODY_SCROLLER_CLASS} [data-radix-scroll-area-viewport]`,
    )!;
    const trigger = screen.getByTestId('doc-rail-comments');
    const content = screen.getByTestId('document-editor-content');

    expect(viewport.contains(trigger)).toBe(true);
    expect(viewport.firstElementChild!.contains(trigger)).toBe(true);
    expect(
      trigger.compareDocumentPosition(content) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('renders the body and the whole-document entry', () => {
    render(<DocumentEditor handle={handle} />);
    expect(screen.getByTestId('document-editor-content')).toBeInTheDocument();
    expect(screen.getByTestId('doc-rail-comments')).toBeInTheDocument();
  });

  /**
   * Put one link in the body and drop the caret inside it.
   * @param text - The link's text.
   * @returns Nothing; the editor on `handle` is written to.
   */
  const caretInsideALink = async (text = 'our docs'): Promise<void> => {
    const { editor } = handle;
    editor.replaceBlocks(editor.document, [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'see ', styles: {} },
          { type: 'link', href: 'https://a.example/docs', content: text },
          { type: 'text', text: ' now', styles: {} },
        ],
      },
    ] as never);
    let inside = -1;
    const { doc: pmDoc, schema } = editor.prosemirrorState;
    pmDoc.descendants((node, pos) => {
      if (
        inside < 0 &&
        node.isText &&
        node.marks.some((m) => m.type === schema.marks.link)
      ) {
        inside = pos + 1;
      }
      return true;
    });
    // The caret raises the toolbar only while the body holds the focus
    // (inner#1127 A20).
    editor.prosemirrorView!.dom.focus();
    editor.transact((tr) => {
      tr.setSelection(TextSelection.create(tr.doc, inside));
    });
  };

  it('raises the link toolbar for someone who can edit', async () => {
    // The other half of the case below: without this one, "no toolbar for a
    // viewer" would pass just as well if the toolbar never appeared at all.
    render(<DocumentEditor handle={handle} />);
    await caretInsideALink();

    await waitFor(() =>
      expect(screen.getByTestId('doc-link-toolbar')).toBeInTheDocument(),
    );
  });

  it('keeps the link toolbar away from a viewer', async () => {
    // Acceptance E1. The toolbar's two controls write to the document, and
    // ProseMirror does not gate a dispatch on whether the editor is editable —
    // so a viewer who can press them strips the link from their own copy.
    //
    // Waited for rather than asserted outright: what puts the toolbar on
    // screen is a state update the caret triggers, and an assertion made
    // before React has flushed it holds whether or not the viewer is gated.
    render(<DocumentEditor handle={handle} readOnly />);
    await caretInsideALink();

    await expect(
      screen.findByTestId('doc-link-toolbar', {}, { timeout: 400 }),
    ).rejects.toThrow();
  });

  /**
   * Let a co-editor write into the shared document.
   * @param write - What the peer does to the paragraph's first text node.
   */
  const peerWrites = (write: (text: Y.XmlText) => void): void => {
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    const group = documentBodyFragment(peer).get(0) as Y.XmlElement;
    const container = group.get(0) as Y.XmlElement;
    const paragraph = container.get(0) as Y.XmlElement;
    write(paragraph.get(0) as Y.XmlText);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
  };

  it('keeps the toolbar on the same link when a peer writes before it', async () => {
    // Acceptance F1. The controller re-asks what link the caret is on for
    // every change, a peer's included, so the toolbar has to survive one that
    // moves the link without touching it.
    render(<DocumentEditor handle={handle} />);
    await caretInsideALink();
    await waitFor(() =>
      expect(screen.getByTestId('doc-link-toolbar')).toBeInTheDocument(),
    );

    peerWrites((text) => {
      text.insert(0, 'AAA ');
    });

    await waitFor(() =>
      expect(handle.editor.prosemirrorState.doc.textContent).toBe(
        'AAA see our docs now',
      ),
    );
    expect(screen.getByTestId('doc-link-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('doc-link-url')).toHaveTextContent(
      'https://a.example/docs',
    );
  });

  it('takes the toolbar away when a peer deletes the link', async () => {
    // Acceptance F2. What the toolbar acts on has gone; it has nothing left to
    // point at.
    render(<DocumentEditor handle={handle} />);
    await caretInsideALink();
    await waitFor(() =>
      expect(screen.getByTestId('doc-link-toolbar')).toBeInTheDocument(),
    );

    peerWrites((text) => {
      text.delete(0, text.length);
    });

    await waitFor(() =>
      expect(screen.queryByTestId('doc-link-toolbar')).not.toBeInTheDocument(),
    );
  });

  // inner#2291 design 7.2: a Space hidden while the right goes and comes back may never render the read-only value
  // (React renders a hidden subtree at its own pace), so the readOnly prop alone cannot drop the address being typed;
  // the loss counted where the right is given does. Modelled directly: the prop stays false while the region's right
  // goes true, false, true.
  describe('an address typed in the link toolbar when the right goes and comes back unrendered', () => {
    const DRAFT = 'https://draft.example/unsent';

    /**
     * Raise the toolbar over a link in a region whose right is given, open its field and type an address.
     * @returns A setter for the region's right.
     */
    const typeAnAddress = async (): Promise<(right: boolean) => void> => {
      const tree = (right: boolean): React.JSX.Element => (
        <EditRightProvider value={right}><DocumentEditor handle={handle} /></EditRightProvider>
      );
      const { rerender } = render(tree(true));
      await caretInsideALink();
      fireEvent.click(await screen.findByTestId('doc-link-edit'));
      fireEvent.change(screen.getByTestId('doc-link-input'), { target: { value: DRAFT } });
      expect(screen.getByTestId('doc-link-input')).toHaveValue(DRAFT);
      return (right) => rerender(tree(right));
    };

    it('is dropped: the toolbar holds the stored address again', async () => {
      const setRight = await typeAnAddress();
      setRight(false);
      setRight(true);
      expect(screen.queryByDisplayValue(DRAFT)).toBeNull();
      const field = screen.queryByTestId('doc-link-input');
      if (field !== null) expect(field).toHaveValue('https://a.example/docs');
    });

    it('control: is kept when the right never went', async () => {
      const setRight = await typeAnAddress();
      setRight(true);
      expect(screen.getByTestId('doc-link-input')).toHaveValue(DRAFT);
    });
  });

  it('brings a landed block into view once, not again each time its Space is shown (inner#1509)', async () => {
    const files: FileUploads = { prepare: () => null };
    const scrollTo = vi.fn();
    const restore = stubPrototype(HTMLElement.prototype, { scrollTo: scrollTo as typeof HTMLElement.prototype.scrollTo });
    try {
      const at = (mode: 'visible' | 'hidden', landed: ProposalLocation | null): React.JSX.Element => (
        <React.Activity mode={mode}>
          <DocumentEditor handle={handle} files={files} landed={landed} />
        </React.Activity>
      );
      const { rerender } = render(at('visible', null));
      const landed = writtenLocation();
      rerender(at('visible', landed));
      await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));

      rerender(at('hidden', landed));
      rerender(at('visible', landed));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(scrollTo).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it.each(['paragraph', 'table'] as const)('outlines the landed %s itself, leaving descendant blocks out of its measurement', async (kind) => {
    const { editor } = handle;
    const { rerender } = render(<DocumentEditor handle={handle} />);
    editor.replaceBlocks(editor.document, [kind === 'table'
      ? tableBlock({ rows: [{ cells: ['H1', 'H2'] }, { cells: ['A', 'B'] }] })
      : { type: 'paragraph', content: 'Parent', children: [{ type: 'paragraph', content: 'Child' }] },
    ] as never);
    const location = writtenLocation();
    const blockId = location.blockId;
    const block = handle.surface.querySelector<HTMLElement>(`[data-id="${blockId}"]`)!;
    const own = kind === 'table' ? block : block.querySelector<HTMLElement>(':scope > .bn-block > .bn-block-content')!;
    const nested = block.querySelectorAll<HTMLElement>('.bn-block-content')[kind === 'table' ? 0 : 1]!;
    expect(nested).not.toBe(own);
    const viewport = document.querySelector<HTMLElement>(`.${BODY_SCROLLER_CLASS} [data-radix-scroll-area-viewport]`)!;
    const spies = [
      vi.spyOn(own, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 90, 300, 160)),
      vi.spyOn(nested, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 100, 90, 20)),
      vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 500, 400)),
    ];
    viewport.style.setProperty('--space-2', '8px');
    viewport.scrollTop = 30;
    viewport.scrollLeft = 5;
    try {
      rerender(<DocumentEditor handle={handle} landed={location} />);

      await waitFor(() => expect(screen.getByTestId('document-proposal-landed')).toHaveStyle({
        top: '92px', left: '27px', width: '316px', height: '176px',
      }));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it.each(['timer', 'replacement', 'hidden'] as const)('remeasures a growing landed table, scrolls once and retires its callbacks after %s', async (ending) => {
    const observers: ControlledResizeObserver[] = [];
    const originalResizeObserver = globalThis.ResizeObserver;
    /** Delivers browser size notifications, including a previously queued delivery. */
    class ControlledResizeObserver implements ResizeObserver {
      readonly targets = new Set<Element>();

      /** Saves the callback that receives a browser layout notification. */
      constructor(readonly callback: ResizeObserverCallback) {
        observers.push(this);
      }

      /** Watches one real DOM element. */
      observe(target: Element): void { this.targets.add(target); }
      /** Stops watching one element. */
      unobserve(target: Element): void { this.targets.delete(target); }
      /** Ends active observations; already queued deliveries remain test inputs. */
      disconnect(): void { this.targets.clear(); }
      /** Delivers the current geometry of the given observed elements. */
      deliver(targets: readonly Element[] = [...this.targets]): void {
        const entries = targets.map((target): ResizeObserverEntry => {
          const contentRect = target.getBoundingClientRect();
          const size = [{ inlineSize: contentRect.width, blockSize: contentRect.height }];
          return { target, contentRect, borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size };
        });
        if (entries.length > 0) this.callback(entries, this);
      }
    }
    vi.stubGlobal('ResizeObserver', ControlledResizeObserver);
    const at = (mode: 'visible' | 'hidden', landed: ProposalLocation | null): React.JSX.Element => (
      <React.Activity mode={mode}><DocumentEditor handle={handle} landed={landed} /></React.Activity>
    );
    const { rerender, unmount } = render(at('visible', null));
    const spies: Array<{ mockRestore: () => void }> = [];
    try {
      act(() => handle.editor.replaceBlocks(handle.editor.document, [
        tableBlock({ rows: [{ cells: ['H1', 'H2'] }, { cells: ['A', 'B'] }] }),
        { type: 'paragraph', content: 'NEXT' },
      ] as never));
      await waitFor(() => expect(handle.surface.querySelectorAll('.doc-table-frame')).toHaveLength(1));
      const location = writtenLocation();
      const block = handle.surface.querySelector<HTMLElement>(`[data-id="${location.blockId}"]`)!;
      const viewport = document.querySelector<HTMLElement>(`.${BODY_SCROLLER_CLASS} [data-radix-scroll-area-viewport]`)!;
      let bounds = new DOMRect(40, 90, 300, 160);
      spies.push(vi.spyOn(block, 'getBoundingClientRect').mockImplementation(() => bounds));
      spies.push(vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 500, 400)));
      const scroll = vi.spyOn(viewport, 'scrollTo').mockImplementation(() => undefined);
      spies.push(scroll);
      viewport.style.setProperty('--space-2', '8px');
      viewport.scrollTop = 30;
      viewport.scrollLeft = 5;
      const bytes = Y.encodeStateAsUpdate(doc);
      const tree: unknown = handle.editor.prosemirrorState.doc.toJSON();
      const undo = [...handle.undoManager.undoStack];
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      rerender(at('visible', location));
      expect(screen.getByTestId('document-proposal-landed')).toHaveStyle({
        top: '92px', left: '27px', width: '316px', height: '176px',
      });
      expect(scroll).toHaveBeenCalledTimes(1);

      bounds = new DOMRect(50, 110, 420, 210);
      act(() => { for (const observer of [...observers]) observer.deliver(); });
      expect(screen.getByTestId('document-proposal-landed')).toHaveStyle({
        top: '112px', left: '37px', width: '436px', height: '226px',
      });
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(bytes);
      expect(handle.editor.prosemirrorState.doc.toJSON()).toEqual(tree);
      expect(handle.undoManager.undoStack).toEqual(undo);
      const queued = observers.map((observer) => ({ observer, targets: [...observer.targets] }));

      if (ending === 'replacement') {
        const proposalId = '55555555-5555-4555-8555-555555555555';
        const blockId = deriveId(`document-proposal:${proposalId}:0`);
        const view = handle.editor.prosemirrorView!;
        const secondPos = 1 + view.state.doc.firstChild!.firstChild!.nodeSize;
        const second = view.state.doc.nodeAt(secondPos)!;
        act(() => view.dispatch(view.state.tr.setNodeMarkup(secondPos, undefined, { ...second.attrs, id: blockId })));
        const next = publication({ how: 'write', blockId }, {
          proposalId, spaceId: 'd1', spaceName: 'Document', kind: 'insert', blockId: null,
          body: 'NEXT', title: 'Suggestion', heading: '', original: '', blockType: null, lossy: false,
        });
        const own = handle.surface.querySelector<HTMLElement>(`[data-id="${blockId}"] .bn-block-content`)!;
        spies.push(vi.spyOn(own, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 160, 160, 40)));
        rerender(at('visible', next));
        expect(screen.getByTestId('document-proposal-landed')).toHaveStyle({
          top: '162px', left: '67px', width: '176px', height: '56px',
        });
      } else if (ending === 'timer') {
        act(() => vi.advanceTimersByTime(2000));
        expect(screen.queryByTestId('document-proposal-landed')).toBeNull();
      } else {
        rerender(at('hidden', location));
        expect(screen.queryByTestId('document-proposal-landed')).toBeNull();
      }
      bounds = new DOMRect(5, 5, 900, 700);
      act(() => { for (const delivery of queued) delivery.observer.deliver(delivery.targets); });
      if (ending === 'replacement') {
        expect(screen.getByTestId('document-proposal-landed')).toHaveStyle({
          top: '162px', left: '67px', width: '176px', height: '56px',
        });
      } else {
        expect(screen.queryByTestId('document-proposal-landed')).toBeNull();
      }
      expect(scroll).toHaveBeenCalledTimes(ending === 'replacement' ? 2 : 1);
    } finally {
      unmount();
      vi.useRealTimers();
      for (const spy of spies) spy.mockRestore();
      vi.stubGlobal('ResizeObserver', originalResizeObserver);
    }
  });

  it('opens the panel on a comment an Agent proposal landed, the way a comment the user wrote is shown (inner#1509)', async () => {
    const files: FileUploads = { prepare: () => null };
    const { editor } = handle;
    const { rerender } = render(<DocumentEditor handle={handle} files={files} />);
    editor.replaceBlocks(editor.document, await editor.tryParseMarkdownToBlocks('The hero arrives.'));
    const block = editor.document[0] as { id: string };
    const proposal = {
      proposalId: '33333333-3333-4333-8333-333333333333',
      spaceId: '44444444-4444-4444-8444-444444444444',
      spaceName: 'Storyboard',
      kind: 'comment' as const,
      blockId: block.id,
      quote: 'hero',
      body: 'Who?',
      title: 't',
      heading: '',
      original: 'The hero arrives.',
      blockType: 'paragraph',
      lossy: false,
    };
    await landProposal(handle, proposal, 'comment', () => ({ available: true, writeAccess: 'granted' }), { name: '', text: '' });
    const landed = landedAt(handle, proposal);
    expect(landed?.how).toBe('comment');

    if (landed === null) throw new Error('The fixture has no landing.');
    const location = publication(landed, proposal);
    act(() => requestCommentLocation(editor, location));
    rerender(<DocumentEditor handle={handle} files={files} landed={location} />);

    await waitFor(() => expect(screen.getByTestId('doc-comment-rail')).toBeInTheDocument());
    expect(selectedThreadsIn(editor.prosemirrorState)).toEqual([landed?.how === 'comment' ? landed.threadId : '']);
    expect(screen.queryByTestId('document-proposal-landed')).not.toBeInTheDocument();
  });

  describe('a located proposal (inner#1646)', () => {
    /**
     * A located spot for the chrome to draw.
     * @param target - The block the proposal points at, and a comment's quote.
     * @param target.blockId - The block, or null for the end.
     * @param target.quote - A comment's quoted words.
     * @returns The published location.
     */
    function located(target: { blockId: string | null; quote?: string }): ProposalLocation {
      const proposal: DocumentProposal = {
        proposalId: '33333333-3333-4333-8333-333333333333', spaceId: 'd1', spaceName: 'Document',
        kind: target.quote === undefined ? 'rewrite' : 'comment', blockId: target.blockId, ...(target.quote === undefined ? {} : { quote: target.quote }),
        body: 'Output', title: 'Suggestion', heading: '', original: '', blockType: null, lossy: false,
      };
      return Object.freeze({ how: 'source', ...target, documentName: NAME, handle, pending: { proposal, action: 'locate', order: 0 }, owner: {} }) as unknown as ProposalLocation;
    }

    /** The body's own scroller. */
    const bodyViewport = (): HTMLElement => document.querySelector<HTMLElement>(`.${BODY_SCROLLER_CLASS} [data-radix-scroll-area-viewport]`)!;

    /**
     * Gives each DOM range the rectangle of the words it covers.
     * @param rects - A rectangle by the words a range covers.
     * @returns The spy, to restore.
     */
    function rangeRects(rects: Readonly<Record<string, DOMRect>>): MockInstance {
      return vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
        return rects[this.toString()] ?? new DOMRect(0, 0, 0, 0);
      });
    }

    it('outlines the whole block a rewrite points at, and scrolls it into view', async () => {
      const { editor } = handle;
      const { rerender } = render(<DocumentEditor handle={handle} />);
      editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'Before' }, { type: 'paragraph', content: 'Target' }] as never);
      const blockId = (editor.document[1] as { id: string }).id;
      const own = handle.surface.querySelector<HTMLElement>(`[data-id="${blockId}"]`)!;
      const firstLine = own.querySelector<HTMLElement>(':scope > .bn-block > .bn-block-content')!;
      const viewport = bodyViewport();
      const spies = [
        vi.spyOn(own, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 90, 300, 160)),
        vi.spyOn(firstLine, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 90, 300, 30)),
        vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 500, 400)),
      ];
      const scroll = vi.spyOn(viewport, 'scrollTo').mockImplementation(() => undefined);
      viewport.style.setProperty('--space-2', '8px');
      viewport.scrollTop = 30;
      viewport.scrollLeft = 5;
      try {
        rerender(<DocumentEditor handle={handle} landed={located({ blockId })} />);

        await waitFor(() => expect(screen.getByTestId('document-proposal-landed')).toHaveStyle({
          top: '92px', left: '27px', width: '316px', height: '176px',
        }));
        expect(scroll).toHaveBeenCalledOnce();
      } finally {
        for (const spy of spies) spy.mockRestore();
        scroll.mockRestore();
      }
    });

    it('outlines a located block with the blocks nested under it, which a rewrite replaces too (implementation review round 1)', async () => {
      const { editor } = handle;
      const { rerender } = render(<DocumentEditor handle={handle} />);
      editor.replaceBlocks(editor.document, [
        { type: 'bulletListItem', content: 'Parent', children: [{ type: 'bulletListItem', content: 'Child' }] },
      ] as never);
      const blockId = (editor.document[0] as { id: string }).id;
      const outer = handle.surface.querySelector<HTMLElement>(`[data-id="${blockId}"]`)!;
      const own = outer.querySelector<HTMLElement>(':scope > .bn-block > .bn-block-content')!;
      const viewport = bodyViewport();
      const spies = [
        vi.spyOn(outer, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 90, 300, 160)),
        vi.spyOn(own, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 90, 300, 30)),
        vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 500, 400)),
      ];
      const scroll = vi.spyOn(viewport, 'scrollTo').mockImplementation(() => undefined);
      viewport.style.setProperty('--space-2', '8px');
      viewport.scrollTop = 30;
      viewport.scrollLeft = 5;
      try {
        rerender(<DocumentEditor handle={handle} landed={located({ blockId })} />);

        await waitFor(() => expect(screen.getByTestId('document-proposal-landed')).toHaveStyle({
          top: '92px', left: '27px', width: '316px', height: '176px',
        }));
      } finally {
        for (const spy of spies) spy.mockRestore();
        scroll.mockRestore();
      }
    });

    it('starts a located block\'s outline at its first line, leaving the margin above it out (visual review)', async () => {
      const { editor } = handle;
      const { rerender } = render(<DocumentEditor handle={handle} />);
      editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'Before' }, { type: 'paragraph', content: 'Target' }] as never);
      const location = located({ blockId: (editor.document[1] as { id: string }).id });
      const outer = handle.surface.querySelector<HTMLElement>(`[data-id="${location.blockId!}"]`)!;
      const own = outer.querySelector<HTMLElement>(':scope > .bn-block > .bn-block-content')!;
      const viewport = bodyViewport();
      const spies = [
        vi.spyOn(outer, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 90, 300, 160)),
        vi.spyOn(own, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 102, 300, 30)),
        vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 500, 400)),
      ];
      const scroll = vi.spyOn(viewport, 'scrollTo').mockImplementation(() => undefined);
      viewport.style.setProperty('--space-2', '8px');
      viewport.scrollTop = 30;
      viewport.scrollLeft = 5;
      try {
        rerender(<DocumentEditor handle={handle} landed={location} />);

        await waitFor(() => expect(screen.getByTestId('document-proposal-landed')).toHaveStyle({
          top: '104px', left: '27px', width: '316px', height: '164px',
        }));
      } finally {
        for (const spy of spies) spy.mockRestore();
        scroll.mockRestore();
      }
    });

    it('outlines only a comment\'s quoted words, the box around every cell they run across', async () => {
      const { editor } = handle;
      const { rerender } = render(<DocumentEditor handle={handle} />);
      editor.replaceBlocks(editor.document, [tableBlock({ rows: [{ cells: ['Shot', 'Action'] }, { cells: ['Close', 'She turns'] }] })] as never);
      const blockId = (editor.document[0] as { id: string }).id;
      await waitFor(() => expect(document.querySelector('.doc-table-frame [data-radix-scroll-area-viewport]')).not.toBeNull());
      const table = document.querySelector<HTMLElement>('.doc-table-frame [data-radix-scroll-area-viewport]')!;
      const viewport = bodyViewport();
      const spies: MockInstance[] = [
        rangeRects({ Close: new DOMRect(100, 200, 40, 20), 'She turns': new DOMRect(200, 210, 70, 20) }),
        vi.spyOn(HTMLTableCellElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 200, 90, 30)),
        vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 500, 400)),
        vi.spyOn(table, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 500, 400)),
      ];
      const sideways = vi.spyOn(table, 'scrollTo').mockImplementation(() => undefined);
      viewport.style.setProperty('--space-2', '8px');
      viewport.scrollTop = 30;
      viewport.scrollLeft = 5;
      try {
        rerender(<DocumentEditor handle={handle} landed={located({ blockId, quote: 'Close\nShe turns' })} />);

        await waitFor(() => expect(screen.getByTestId('document-proposal-landed')).toHaveStyle({
          top: '202px', left: '87px', width: '186px', height: '46px',
        }));
        expect(sideways).not.toHaveBeenCalled();
      } finally {
        for (const spy of spies) spy.mockRestore();
        sideways.mockRestore();
      }
    });

    it('scrolls a wide table sideways to the quoted words before scrolling the body, outlining only what its frame shows', async () => {
      const { editor } = handle;
      const { rerender } = render(<DocumentEditor handle={handle} />);
      editor.replaceBlocks(editor.document, [tableBlock({ rows: [{ cells: ['Shot', 'Action'] }, { cells: ['Close', 'She turns'] }] })] as never);
      const blockId = (editor.document[0] as { id: string }).id;
      await waitFor(() => expect(document.querySelector('.doc-table-frame [data-radix-scroll-area-viewport]')).not.toBeNull());
      const table = document.querySelector<HTMLElement>('.doc-table-frame [data-radix-scroll-area-viewport]')!;
      const viewport = bodyViewport();
      const order: string[] = [];
      const spies: MockInstance[] = [
        // The words and their cell run past the frame's right edge; the stubs do not move them when it scrolls.
        rangeRects({ 'She turns': new DOMRect(250, 210, 130, 20) }),
        vi.spyOn(HTMLTableCellElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(250, 210, 130, 20)),
        vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 500, 400)),
        vi.spyOn(table, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 300, 400)),
      ];
      const sideways = vi.spyOn(table, 'scrollTo').mockImplementation(() => { order.push('table'); });
      const down = vi.spyOn(viewport, 'scrollTo').mockImplementation(() => { order.push('body'); });
      viewport.style.setProperty('--space-2', '8px');
      try {
        rerender(<DocumentEditor handle={handle} landed={located({ blockId, quote: 'She turns' })} />);

        await waitFor(() => expect(down).toHaveBeenCalled());
        expect(sideways).toHaveBeenCalledWith({ left: 70, behavior: 'instant' });
        expect(order).toEqual(['table', 'body']);
        expect(screen.getByTestId('document-proposal-landed')).toHaveStyle({ left: '232px', width: '76px', top: '182px', height: '36px' });
      } finally {
        for (const spy of spies) spy.mockRestore();
        sideways.mockRestore();
        down.mockRestore();
      }
    });

    it('draws nothing once the block it points at is deleted', async () => {
      const { editor } = handle;
      const { rerender } = render(<DocumentEditor handle={handle} />);
      editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'Before' }, { type: 'paragraph', content: 'Target' }] as never);
      const blockId = (editor.document[1] as { id: string }).id;
      const location = located({ blockId });
      editor.removeBlocks([blockId]);

      rerender(<DocumentEditor handle={handle} landed={location} />);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(screen.queryByTestId('document-proposal-landed')).toBeNull();
    });
  });
});
