// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { act, cleanup, fireEvent, screen } from '@testing-library/react';

import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatAttachedChip } from '@breatic/shared';
import { resetPreviewRecords } from '@web/lib/preview-src';
import { AttachmentChip } from '@web/pages/project/chat/AttachmentChip';
import { PREVIEW_ROWS } from '@web/pages/project/chat/attachment-preview';
import { HOVER_OPEN_DELAY_MS } from '@web/spaces/canvas/nodes/_shared/hover-preview-timing';
import { ownDirection } from '@web/test-utils/own-direction';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/**
 * Hovers an element long enough for a preview to open.
 * @param card - The element under the pointer.
 */
function hover(card: HTMLElement): void {
  fireEvent.pointerEnter(card, { pointerType: 'mouse' });
  act(() => {
    vi.advanceTimersByTime(HOVER_OPEN_DELAY_MS + 10);
  });
}

/**
 * The part of a card that opens its preview: its kind and name.
 * @returns The label element.
 */
const label = (): HTMLElement => screen.getByTestId('card').firstElementChild as HTMLElement;

const canvasChip = (count: number): ChatAttachedChip => ({
  id: 'c',
  type: 'canvas',
  name: '',
  data_snapshot: {
    nodes: Array.from({ length: count }, (_, i) => ({
      id: `n${i}`,
      type: i === 0 ? 'image' : 'text',
      position: { x: 0, y: 0 },
      data: { kind: i === 0 ? 'image' : 'text', name: `Node ${i}`, content: i === 0 ? 'https://a/i.png' : 'words' },
    })),
    edges: [],
  },
});

describe('AttachmentChip kind', () => {
  it('shows the kind as an icon before the name, with no word for it', () => {
    renderWithTooltips(<AttachmentChip id='f' type='image' name='a.png' testId='card' />);

    expect(label().querySelector('svg')).not.toBeNull();
    expect(label().textContent).toBe('a.png');
  });
});

describe('AttachmentChip hover preview', () => {
  it('shows an uploaded image when the card is hovered', () => {
    vi.useFakeTimers();
    const chip: ChatAttachedChip = { id: 'f', type: 'image', name: 'a.png', data_snapshot: { url: 'https://a/i.png' } };
    renderWithTooltips(<AttachmentChip id='f' type='image' name='a.png' chip={chip} testId='card' />);
    hover(label());
    const content = screen.getByTestId('hover-preview-content');
    expect(content.querySelector('img')?.getAttribute('src')).toBe('https://a/i.png');
  });

  it('lists the nodes of a canvas card, with a still where there is one, and counts the rest', () => {
    vi.useFakeTimers();
    const chip = canvasChip(PREVIEW_ROWS + 2);
    renderWithTooltips(<AttachmentChip id='c' type='canvas' name='' chip={chip} testId='card' />);
    hover(label());
    const rows = screen.getAllByTestId('attachment-preview-row');
    expect(rows).toHaveLength(PREVIEW_ROWS);
    expect(rows[0]?.textContent).toBe('Node 0');
    expect(rows[0]?.querySelector('img')?.getAttribute('src')).toBe('https://a/i.png');
    expect(rows[1]?.querySelector('img')).toBeNull();
    expect(rows[1]?.querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('attachment-preview-more').textContent).toContain('2');
  });

  it('counts the nodes of an unnamed canvas card from what it carries', () => {
    renderWithTooltips(<AttachmentChip id='c' type='canvas' name='' chip={canvasChip(3)} testId='card' />);
    expect(screen.getByTestId('card').textContent).toContain('3');
  });

  it('opens nothing for a card that has no address yet', () => {
    vi.useFakeTimers();
    renderWithTooltips(<AttachmentChip id='f' type='image' name='a.png' status='uploading' testId='card' />);
    hover(label());
    expect(screen.queryByTestId('hover-preview-content')).not.toBeInTheDocument();
  });

  it('keeps the same card, and focus on its remove button, when its upload finishes', () => {
    const chip: ChatAttachedChip = { id: 'f', type: 'image', name: 'a.png', data_snapshot: { url: 'https://a/i.png' } };
    const view = (ready: boolean): React.JSX.Element => (
      <AttachmentChip
        id='f'
        type='image'
        name='a.png'
        status={ready ? 'ready' : 'uploading'}
        chip={ready ? chip : undefined}
        onRemove={() => undefined}
        testId='card'
      />
    );
    const { rerender } = renderWithTooltips(view(false));
    const button = screen.getByRole('button');
    button.focus();
    rerender(view(true));
    expect(screen.getByRole('button')).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it('opens its preview above the card, clear of the box below it', () => {
    vi.useFakeTimers();
    const chip: ChatAttachedChip = { id: 'f', type: 'image', name: 'a.png', data_snapshot: { url: 'https://a/i.png' } };
    renderWithTooltips(<AttachmentChip id='f' type='image' name='a.png' chip={chip} testId='card' />);
    hover(label());

    expect(screen.getByTestId('hover-preview-content')).toHaveAttribute('data-side', 'top');
  });

  it('opens no preview when the keyboard lands on the remove button', () => {
    vi.useFakeTimers();
    const chip: ChatAttachedChip = { id: 'f', type: 'image', name: 'a.png', data_snapshot: { url: 'https://a/i.png' } };
    renderWithTooltips(<AttachmentChip id='f' type='image' name='a.png' chip={chip} onRemove={() => undefined} testId='card' />);
    act(() => {
      screen.getByRole('button').focus();
      vi.advanceTimersByTime(HOVER_OPEN_DELAY_MS + 10);
    });

    expect(screen.queryByTestId('hover-preview-content')).not.toBeInTheDocument();
  });

  it('opens no preview when the pointer is on the remove button', () => {
    vi.useFakeTimers();
    const chip: ChatAttachedChip = { id: 'f', type: 'image', name: 'a.png', data_snapshot: { url: 'https://a/i.png' } };
    renderWithTooltips(<AttachmentChip id='f' type='image' name='a.png' chip={chip} onRemove={() => undefined} testId='card' />);
    hover(screen.getByRole('button'));

    expect(screen.queryByTestId('hover-preview-content')).not.toBeInTheDocument();
  });
});


describe('AttachmentChip canvas rows — the thumbnail shows the stored preview (inner#1320)', () => {
  beforeEach(() => {
    resetPreviewRecords();
  });

  it('a stored image node renders its preview address in the row thumbnail', () => {
    vi.useFakeTimers();
    const stored =
      'https://resource-dev.breatic.cc/image/2026-09-30/1_18f58aed-b802-4243-a8ea-02d377de9679.png';
    const chip: ChatAttachedChip = {
      id: 'c',
      type: 'canvas',
      name: '',
      data_snapshot: {
        nodes: [
          { id: 'n0', type: 'image', position: { x: 0, y: 0 }, data: { name: 'Node 0', content: stored } },
          { id: 'n1', type: 'text', position: { x: 0, y: 0 }, data: { name: 'Node 1', content: 'words' } },
        ],
        edges: [],
      },
    };
    renderWithTooltips(<AttachmentChip id='c' type='canvas' name='' chip={chip} testId='card' />);
    hover(label());
    const row = screen.getAllByTestId('attachment-preview-row')[0];
    expect(row?.querySelector('img')?.getAttribute('src')).toBe(`${stored}.preview.webp`);
  });
});

describe('AttachmentChip — the name of a file', () => {
  it('reads in the direction of its own words (inner#2466)', () => {
    renderWithTooltips(<AttachmentChip id='f' type='image' name='ميناء.png' testId='card' />);
    expect(ownDirection(screen.getByTestId('card'), 'ميناء.png')).toEqual({ dir: 'auto', from: 'ميناء.png' });
  });
});
