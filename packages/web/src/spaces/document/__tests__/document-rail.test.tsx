// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The column of buttons in the body's right-hand gutter (inner#2142 design
 * 8.1, 17.4): top to bottom comments, snapshots, the four extractions and the
 * style settings; hovering a button shows its name and nothing else; the
 * comments button opens the comment panel straight away, with no `⋯` menu in
 * between; and the column is gone while the comment panel is open. Saving a
 * snapshot sits in the snapshot panel's header (design 8.3).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import userEvent from '@testing-library/user-event';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { t } from '@breatic/shared';

import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import { DocumentEditor } from '@web/spaces/document/DocumentEditor';
import { DocumentRail } from '@web/spaces/document/DocumentRail';
import {
  _resetDocumentEditorCacheForTests,
  type DocumentEditorHandle,
} from '@web/spaces/document/document-editor-cache';
import { useDocumentEditor } from '@web/spaces/document/use-document-editor';

/** The document the snapshot rows are for. */
const SCOPE = { projectId: 'p', spaceId: 's' };

/** Each button top to bottom: its test id, the key of its name, and that name in English. */
const BUTTONS = [
  ['doc-rail-open', 'spaces.document.rail.open', 'Open document'],
  ['doc-rail-comments', 'spaces.document.rail.comments', 'Comments'],
  ['doc-rail-snapshots', 'spaces.document.rail.snapshots', 'Snapshots'],
  ['doc-rail-extract-character', 'spaces.document.rail.extract.character', 'Character extraction'],
  ['doc-rail-extract-scene', 'spaces.document.rail.extract.scene', 'Scene extraction'],
  ['doc-rail-extract-prop', 'spaces.document.rail.extract.prop', 'Prop extraction'],
  ['doc-rail-extract-shot', 'spaces.document.rail.extract.shot', 'Shot extraction'],
  ['doc-rail-styles', 'spaces.document.rail.styles', 'Style settings'],
] as const;

/**
 * The rail of an editor in a Project, every entry offered.
 * @param overrides - Props to change.
 * @returns The doubles behind its entries.
 */
function showRail(overrides: Partial<ComponentProps<typeof DocumentRail>> = {}): { onOpenComments: ReturnType<typeof vi.fn>; onExtract: ReturnType<typeof vi.fn>; onOpenDocument: ReturnType<typeof vi.fn> } {
  const onOpenComments = vi.fn();
  const onExtract = vi.fn();
  const onOpenDocument = vi.fn();
  render(
    <DocumentRail
      onOpenDocument={onOpenDocument}
      openingDocument={false}
      commentsOpen={false}
      onOpenComments={onOpenComments}
      unresolvedComments={0}
      onOpenSnapshots={vi.fn()}
      onExtract={onExtract}
      extracting={null}
      onOpenStyles={vi.fn()}
      {...overrides}
    />,
  );
  return { onOpenComments, onExtract, onOpenDocument };
}

describe('the rail', () => {
  it('lists open document, comments, snapshots, the four extractions and the style settings, top to bottom', () => {
    showRail();
    const ids = within(screen.getByTestId('doc-rail')).getAllByRole('button').map((button) => button.getAttribute('data-testid'));
    expect(ids).toEqual(BUTTONS.map(([id]) => id));
  });

  it.each(BUTTONS)('%s is named by %s', (id, key, english) => {
    showRail();
    expect(t(key)).toBe(english);
    expect(screen.getByTestId(id).getAttribute('aria-label')).toBe(english);
  });

  it.each(BUTTONS)('%s shows only its name on hover', async (id, _key, english) => {
    const user = userEvent.setup();
    showRail();

    await user.hover(screen.getByTestId(id));

    const tip = await screen.findByRole('tooltip');
    expect(tip.textContent).toBe(english);
  });

  it('opens the comment panel on one press of the comments button, with no menu', async () => {
    const user = userEvent.setup();
    const { onOpenComments } = showRail();

    await user.click(screen.getByTestId('doc-rail-comments'));

    expect(onOpenComments).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('has no `⋯` menu any more', () => {
    showRail();
    expect(screen.queryByTestId('doc-doc-menu-trigger')).toBeNull();
  });

  it('marks the comments button with a dot while something is unresolved, and only then', () => {
    const { unmount } = render(
      <DocumentRail onOpenDocument={null} openingDocument={false} commentsOpen={false} onOpenComments={vi.fn()} unresolvedComments={0} onOpenSnapshots={null} onExtract={null} extracting={null} onOpenStyles={null} />,
    );
    expect(screen.queryByTestId('doc-rail-comments-dot')).toBeNull();
    unmount();
    showRail({ unresolvedComments: 2 });
    expect(within(screen.getByTestId('doc-rail-comments')).getByTestId('doc-rail-comments-dot')).toBeInTheDocument();
  });

  it('starts shot extraction from its button and shows it pressed while its panel is open', async () => {
    const user = userEvent.setup();
    const { onExtract } = showRail({ extracting: 'shot' });

    await user.click(screen.getByTestId('doc-rail-extract-shot'));

    expect(onExtract).toHaveBeenCalledWith('shot');
    expect(screen.getByTestId('doc-rail-extract-shot')).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens a document on one press of its button, with a line between it and the comments', async () => {
    const user = userEvent.setup();
    const { onOpenDocument } = showRail();

    await user.click(screen.getByTestId('doc-rail-open'));

    expect(onOpenDocument).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('doc-rail-open').nextElementSibling?.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows its button busy and takes no second press while a file is being read', async () => {
    const user = userEvent.setup();
    const { onOpenDocument } = showRail({ openingDocument: true });

    await user.click(screen.getByTestId('doc-rail-open'));

    expect(screen.getByTestId('doc-rail-open')).toHaveAttribute('aria-busy', 'true');
    expect(onOpenDocument).not.toHaveBeenCalled();
  });

  it('draws no column at all while the comment panel is open', () => {
    showRail({ commentsOpen: true });
    expect(screen.queryByTestId('doc-rail')).toBeNull();
  });

  it('offers a viewer no opening and no extraction, and still the comments button first', () => {
    showRail({ onOpenDocument: null, onExtract: null });
    const ids = within(screen.getByTestId('doc-rail')).getAllByRole('button').map((button) => button.getAttribute('data-testid'));
    expect(ids).toEqual(['doc-rail-comments', 'doc-rail-snapshots', 'doc-rail-styles']);
  });
});

describe('the rail in an editor', () => {
  const NAME = 'project-p/document-rail';
  let doc: Y.Doc;
  let awareness: Awareness;
  let handle: DocumentEditorHandle;

  beforeEach(async () => {
    doc = new Y.Doc();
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

  it('puts the comments button at the top of the rail and no `⋯` menu', () => {
    render(<DocumentEditor handle={handle} />);
    const first = within(screen.getByTestId('doc-rail')).getAllByRole('button')[0];
    expect(first?.getAttribute('data-testid')).toBe('doc-rail-comments');
    expect(screen.queryByTestId('doc-doc-menu-trigger')).toBeNull();
  });

  it('puts the snapshots on the rail for an editor and a viewer, and none for a body with no document behind it', () => {
    const { unmount } = render(<DocumentEditor handle={handle} scope={SCOPE} readOnly />);
    expect(screen.getByTestId('doc-rail-snapshots')).toBeInTheDocument();
    unmount();
    render(<DocumentEditor handle={handle} />);
    expect(screen.queryByTestId('doc-rail-snapshots')).toBeNull();
  });

  it('opens the name dialog from the snapshot panel header, leaving the document as it was', async () => {
    const user = userEvent.setup();
    render(<DocumentEditor handle={handle} scope={SCOPE} />);
    const before = JSON.stringify(handle.editor.document);
    await user.click(screen.getByTestId('doc-rail-snapshots'));
    await user.click(await screen.findByTestId('doc-version-save'));

    expect(await screen.findByTestId('doc-snapshot-name-dialog')).toBeInTheDocument();
    expect(JSON.stringify(handle.editor.document)).toBe(before);
  });
});
