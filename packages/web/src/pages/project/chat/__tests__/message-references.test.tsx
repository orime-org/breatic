// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

// A sent message keeps its references: they show as blocks in the bubble, and
// copying the message gives the attachments' names.

import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';

import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';
import userEvent from '@testing-library/user-event';
import { attachmentMarker } from '@breatic/shared';

import { MessageBubble } from '@web/pages/project/chat/MessageBubble';
import { HOVER_OPEN_DELAY_MS } from '@web/spaces/canvas/nodes/_shared/hover-preview-timing';
import { ownDirection } from '@web/test-utils/own-direction';
import type { ChatMessage } from '@web/pages/project/chat/types';

const said: ChatMessage = {
  id: 'm1',
  role: 'user',
  content: `compare ${attachmentMarker('a1')} with ${attachmentMarker('gone')}`,
  attachments: [{ id: 'a1', type: 'image', name: 'cover.png', data_snapshot: { url: 'u' } }],
};

describe('a sent message of several paragraphs', () => {
  it('reads each in the direction of its own words (inner#2466)', () => {
    renderWithTooltips(<MessageBubble message={{ id: 'm2', role: 'user', content: 'اكتب مشهدا\nin a harbour' }} />);
    const words = screen.getByTestId('message-bubble-content');
    for (const line of ['اكتب مشهدا', 'in a harbour']) expect(ownDirection(words, line)).toEqual({ dir: 'auto', from: line });
  });
});

describe('a sent message with references', () => {
  it('shows a reference to one of its attachments as a block with the name', () => {
    renderWithTooltips(<MessageBubble message={said} />);

    expect(screen.getByTestId('message-reference')).toHaveTextContent('cover.png');
    expect(screen.getByTestId('message-bubble-content')).not.toHaveTextContent(attachmentMarker('a1'));
  });

  it('cuts the name at the end of its own words, whatever language the message is in (inner#2466)', () => {
    renderWithTooltips(<MessageBubble message={said} />);
    const block = screen.getByTestId('message-reference');
    expect(block).toHaveClass('text-ellipsis', 'overflow-hidden');
    expect(block).toHaveAttribute('dir', 'auto');
  });

  it('marks the block with its kind as an icon, and previews the attachment on hover', () => {
    vi.useFakeTimers();
    try {
      renderWithTooltips(<MessageBubble message={said} />);
      const block = screen.getByTestId('message-reference');

      expect(block.querySelector('svg')).not.toBeNull();
      expect(block.textContent).toBe('cover.png');
      fireEvent.pointerEnter(block, { pointerType: 'mouse' });
      act(() => {
        vi.advanceTimersByTime(HOVER_OPEN_DELAY_MS + 10);
      });
      expect(screen.getByTestId('hover-preview-content').querySelector('img')?.getAttribute('src')).toBe('u');
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a marker for something it did not carry as the text it is', () => {
    renderWithTooltips(<MessageBubble message={said} />);

    expect(screen.getAllByTestId('message-reference')).toHaveLength(1);
    expect(screen.getByTestId('message-bubble-content')).toHaveTextContent(attachmentMarker('gone'));
  });

  it('copies with the names in place of the markers', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderWithTooltips(<MessageBubble message={said} />);

    await userEvent.click(screen.getByTestId('turn-copy'));

    expect(writeText).toHaveBeenCalledWith(`compare cover.png with ${attachmentMarker('gone')}`);
  });

  it('copies an unnamed piece of the canvas the way the bubble names it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const picked: ChatMessage = {
      id: 'm2',
      role: 'user',
      content: `see ${attachmentMarker('c1')}`,
      attachments: [{ id: 'c1', type: 'canvas', name: '', data_snapshot: { nodes: [{}, {}, {}], edges: [] } }],
    };
    renderWithTooltips(<MessageBubble message={picked} />);

    await userEvent.click(screen.getByTestId('turn-copy'));

    expect(screen.getByTestId('message-reference')).toHaveTextContent('3');
    expect(writeText).toHaveBeenCalledWith(`see ${screen.getByTestId('message-reference').textContent ?? ''}`);
    expect(writeText).not.toHaveBeenCalledWith(expect.stringContaining('canvas, 3 nodes'));
  });
});
