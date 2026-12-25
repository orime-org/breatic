// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import * as React from 'react';

import { MentionList, type MentionListRef } from '@web/features/reference-mention/MentionList';
import { stubPrototype } from '@web/test-utils/stub-prototype';
import { referenceKey, renderReferenceRow } from '@web/spaces/canvas/generate/reference-mention-list';
import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import { resetPreviewRecords } from '@web/lib/preview-src';

const row = (id: string): ReferenceRailItem => ({
  refId: `${id}->me`,
  sourceNodeId: id,
  sourceNodeType: 'image',
  sourceNodeName: id.toUpperCase(),
  thumbnail: `${id}.png`,
});

/**
 * Sends a keydown through the list's imperative handle.
 * @param ref - The list ref.
 * @param key - The KeyboardEvent key.
 */
function sendKey(
  ref: React.RefObject<MentionListRef | null>,
  key: string,
): void {
  act(() => {
    ref.current?.onKeyDown(new KeyboardEvent('keydown', { key }));
  });
}

/**
 * Reads which option currently carries the keyboard highlight.
 * @returns The highlighted option's source node id, or null.
 */
function highlighted(): string | null {
  const active = document.querySelector('.bg-accent[data-testid]');
  return (
    active?.getAttribute('data-testid')?.replace('reference-mention-option-', '') ??
    null
  );
}

describe('ReferenceMentionList — rows read from the left edge (user 2026-08-21 #1993)', () => {
  it('leaves no centring class on the row', () => {
    const { container } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow} items={[row('a')]} command={vi.fn()} emptyLabel='none' query='' />,
    );
    // The row is wider than its content, so where the content sits is decided
    // by the flex main axis. `Button`'s cva base centres it, and `cn` resolves
    // the pair: with `justify-start` present twMerge drops `justify-center`,
    // and the class list below is what the browser actually applies.
    const cls =
      container.querySelector('[data-testid="reference-mention-option-a"]')?.className ??
      '';
    expect(cls).toContain('justify-start');
    expect(cls).not.toContain('justify-center');
  });
});

// Adversarial (batch-2 round-1): @tiptap/suggestion re-runs items() — a FRESH
// array every time — whenever the suggestion range MOVES, and a collaborator
// typing anywhere before the @ in the shared prompt moves it. Resetting the
// highlight on array IDENTITY made that remote keystroke silently snap the
// selection back to row 0, so Enter inserted the WRONG reference. The reset
// must key on CONTENT.
describe('ReferenceMentionList — keyboard highlight vs re-rendered pools', () => {
  it('keeps the highlight when a new-identity array carries the same rows (remote prompt edit)', () => {
    const ref = React.createRef<MentionListRef>();
    const { rerender } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref}
        items={[row('a'), row('b'), row('c')]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    sendKey(ref, 'ArrowDown');
    sendKey(ref, 'ArrowDown');
    expect(highlighted()).toBe('c');
    // Same content, fresh array identity — exactly what suggestion onUpdate
    // hands over after a remote edit shifts the range.
    rerender(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref}
        items={[row('a'), row('b'), row('c')]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    expect(highlighted()).toBe('c');
  });

  it('Enter after a same-content re-render picks the highlighted row, not row 0', () => {
    const ref = React.createRef<MentionListRef>();
    const command = vi.fn();
    const { rerender } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref}
        items={[row('a'), row('b'), row('c')]}
        command={command}
        emptyLabel='none' query=''
      />,
    );
    sendKey(ref, 'ArrowDown');
    rerender(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref}
        items={[row('a'), row('b'), row('c')]}
        command={command}
        emptyLabel='none' query=''
      />,
    );
    sendKey(ref, 'Enter');
    expect(command).toHaveBeenCalledTimes(1);
    expect(command.mock.calls[0][0].sourceNodeId).toBe('b');
  });

  it('resets the highlight when the typed query changes', () => {
    const ref = React.createRef<MentionListRef>();
    const { rerender } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref}
        items={[row('a'), row('b'), row('c')]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    sendKey(ref, 'ArrowDown');
    sendKey(ref, 'ArrowDown');
    rerender(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref}
        items={[row('a'), row('c')]}
        command={vi.fn()}
        emptyLabel='none' query='x'
      />,
    );
    expect(highlighted()).toBe('a');
  });

  it('keeps the highlighted row when the rows change under the same query', () => {
    const ref = React.createRef<MentionListRef>();
    const { rerender } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref}
        items={[row('a'), row('b'), row('c')]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    sendKey(ref, 'ArrowDown');
    rerender(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref}
        items={[row('z'), row('a'), row('b'), row('c')]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    expect(highlighted()).toBe('b');
  });

  it('puts the highlight on the first row when the query changes back, too', () => {
    const ref = React.createRef<MentionListRef>();
    const view = (query: string, items: ReferenceRailItem[]): React.JSX.Element => (
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref} items={items} command={vi.fn()} emptyLabel='none' query={query} />
    );
    const { rerender } = render(view('', [row('a'), row('b'), row('c')]));
    sendKey(ref, 'ArrowDown');
    rerender(view('x', [row('a'), row('b')]));
    rerender(view('', [row('a'), row('b'), row('c')]));

    expect(highlighted()).toBe('a');
  });

  it('leaves Shift+Tab alone so the keyboard can move back', () => {
    const ref = React.createRef<MentionListRef>();
    const command = vi.fn();
    render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref} items={[row('a')]} command={command} emptyLabel='none' query='' />,
    );
    let taken = true;
    act(() => {
      taken = ref.current?.onKeyDown(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true })) ?? true;
    });

    expect(taken).toBe(false);
    expect(command).not.toHaveBeenCalled();
  });

  it('moves the highlight to the first row when the highlighted one goes', () => {
    const ref = React.createRef<MentionListRef>();
    const { rerender } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref}
        items={[row('a'), row('b'), row('c')]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    sendKey(ref, 'ArrowDown');
    rerender(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        ref={ref}
        items={[row('a'), row('c')]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    expect(highlighted()).toBe('a');
  });
});

// I1 (batch-5, user 2026-07-12): arrow-key navigation moved the highlight but
// never scrolled it into view, so selecting past the visible rows left the
// chosen row off-screen (the list scrolls with the mouse but not the keyboard).
// The selected row must scroll into view on every keyboard move.
describe('ReferenceMentionList — keyboard selection scrolls into view', () => {
  it('scrolls the newly-selected row into view on ArrowDown', () => {
    const scrolled: Element[] = [];
    const restore = stubPrototype(HTMLElement.prototype, {
      scrollIntoView(this: HTMLElement): void {
        scrolled.push(this);
      },
    });
    try {
      const ref = React.createRef<MentionListRef>();
      const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(row);
      render(
        <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
          ref={ref}
          items={items}
          command={vi.fn()}
          emptyLabel='none' query=''
        />,
      );
      scrolled.length = 0; // ignore the mount-time scroll of row 0
      sendKey(ref, 'ArrowDown'); // → row 1 (b)
      sendKey(ref, 'ArrowDown'); // → row 2 (c)
      const last = scrolled[scrolled.length - 1];
      expect(last?.getAttribute('data-testid')).toBe(
        'reference-mention-option-c',
      );
    } finally {
      restore();
    }
  });
});

// P4 (batch-3, user 2026-07-12): a source with no thumbnail (text / audio / …)
// showed a blanket ImageOff broken-image glyph in the @-picker, inconsistent
// with the prompt chip, which already reads its modality icon via getNodeIcon.
// The picker must show the same per-modality icon so a text node reads as text.
describe('ReferenceMentionList — no-thumbnail modality icon', () => {
  const noThumb = (
    id: string,
    sourceNodeType: ReferenceRailItem['sourceNodeType'],
  ): ReferenceRailItem => ({
    refId: `${id}->me`,
    sourceNodeId: id,
    sourceNodeType,
    sourceNodeName: id.toUpperCase(),
  });

  it('shows the text modality icon (not the broken-image glyph) for a text source', () => {
    const { container } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        items={[noThumb('t', 'text')]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    expect(container.querySelector('.lucide-file-text')).not.toBeNull();
    expect(container.querySelector('.lucide-image-off')).toBeNull();
  });

  it('shows the audio modality icon for an audio source with no thumbnail', () => {
    const { container } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        items={[noThumb('a', 'audio')]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    expect(container.querySelector('.lucide-music')).not.toBeNull();
  });
});

// #1824 consumer ⑥: the `@` picker dropdown must show a video reference's COVER
// frame as its thumbnail (the pool derives `thumbnail = coverUrl` for a video —
// derive-references.thumbnailOf), and a coverless video must degrade to the
// video MODALITY icon, never a broken <img> fed the raw video URL (#1821).
describe('ReferenceMentionList — video reference thumbnail (#1824 consumer ⑥)', () => {
  it('renders the cover frame as the <img> for a video source with a cover', () => {
    const { container } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        items={[
          {
            refId: 'v->me',
            sourceNodeId: 'v',
            sourceNodeType: 'video',
            sourceNodeName: 'Clip',
            thumbnail: 'https://cdn/clip-cover.jpg',
          },
        ]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img!.getAttribute('src')).toBe('https://cdn/clip-cover.jpg');
  });

  it('shows the video modality icon (not a broken image) for a coverless video', () => {
    const { container } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        items={[
          {
            refId: 'v->me',
            sourceNodeId: 'v',
            sourceNodeType: 'video',
            sourceNodeName: 'Clip',
            // No thumbnail: an uploaded video whose cover step failed, or a
            // pre-#1816 upload. Must NOT surface the raw video URL as an <img>.
          },
        ]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    expect(container.querySelector('.lucide-video')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.lucide-image-off')).toBeNull();
  });
});

describe('ReferenceMentionList — the thumbnail shows the stored preview (inner#1320)', () => {
  beforeEach(() => {
    resetPreviewRecords();
  });

  it('a stored video cover renders its preview address in the row thumbnail', () => {
    const stored =
      'https://resource-dev.breatic.cc/video/2026-09-30/1_18f58aed-b802-4243-a8ea-02d377de9679_cover.png';
    const { container } = render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow}
        items={[
          {
            refId: 'v->me',
            sourceNodeId: 'v',
            sourceNodeType: 'video',
            sourceNodeName: 'Clip',
            thumbnail: stored,
          },
        ]}
        command={vi.fn()}
        emptyLabel='none' query=''
      />,
    );
    expect(container.querySelector('img')?.getAttribute('src')).toBe(`${stored}.preview.webp`);
  });
});

describe('ReferenceMentionList — names', () => {
  // The box that cuts a name takes the name's direction, so in Arabic a Latin one is cut at its end, not its beginning.
  it('cuts each node\'s name in its own direction (inner#2466)', () => {
    render(
      <MentionList<ReferenceRailItem> itemKey={referenceKey} renderItem={renderReferenceRow} items={[{ ...row('a'), sourceNodeName: 'Lighthouse, wide angle' }]} command={vi.fn()} emptyLabel='none' query='' />,
    );
    expect(screen.getByText('Lighthouse, wide angle').closest('.truncate')).toHaveAttribute('dir', 'auto');
  });
});
