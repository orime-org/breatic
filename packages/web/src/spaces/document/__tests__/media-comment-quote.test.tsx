// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a comment card says it is about when the comment is on a picture, a
 * video or an audio block (inner#1316 §5.4): a picture by a thumbnail, the
 * other two by their kind's icon, and each by a name — the block's name, else
 * its caption, else the kind.
 */

import { cleanup, render, screen } from '@testing-library/react';
import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { previewUrlFor } from '@breatic/shared';

import { CommentQuote, MediaCommentQuote } from '@web/spaces/document/DocumentCommentCard';
import { ownDirection } from '@web/test-utils/own-direction';
import { expectCutAtItsEnd, rowBoxWith, sidesTurnedByWords } from '@web/test-utils/__tests__/own-direction-layout';

/** An address shaped like one our storage writes, so a preview is stored beside it. */
const STORED = 'https://cdn.example/2026-10-07/1765_12345678-1234-1234-1234-123456789abc.png';

afterEach(cleanup);

describe('CommentQuote (inner#2466)', () => {
  it('keeps the quote rule beside the words, whatever script they are in', () => {
    render(<CommentQuote words='مرحبا بالعالم' testId='q' />);
    const words = screen.getByText('مرحبا بالعالم');

    expect.soft(sidesTurnedByWords(document.body)).toEqual([]);
    expect(rowBoxWith(words, /^border-s$/)).toBe(screen.getByTestId('q'));
  });

  it('cuts the quoted words at their own end', () => {
    render(<CommentQuote words='مرحبا بالعالم' testId='q' />);

    expect(ownDirection(document.body, 'مرحبا بالعالم')).toEqual({ dir: 'auto', from: 'مرحبا بالعالم' });
    expectCutAtItsEnd(screen.getByText('مرحبا بالعالم'));
  });
});

describe('MediaCommentQuote', () => {
  it('shows a picture as a thumbnail, loaded from its preview, beside its name', () => {
    render(<MediaCommentQuote media={{ blockId: 'b', type: 'image', name: 'a.png', caption: 'dawn', url: STORED }} testId='q' />);

    const line = screen.getByTestId('q');
    expect(line.querySelector('img')?.getAttribute('src')).toBe(previewUrlFor(STORED));
    expect(line.textContent).toBe('a.png');
  });

  it('names a nameless block by its caption, with the kind icon for a video', () => {
    render(<MediaCommentQuote media={{ blockId: 'b', type: 'video', name: '', caption: 'ride', url: 'https://cdn.test/v.mp4' }} testId='q' />);

    const line = screen.getByTestId('q');
    expect(line.querySelector('img')).toBeNull();
    expect(line.querySelector('svg')).not.toBeNull();
    expect(line.textContent).toBe('ride');
  });

  // The box that cuts a name takes the name's direction, so in Arabic a Latin one is cut at its end, not its beginning.
  it('cuts the block\'s name in its own direction (inner#2466)', () => {
    render(<MediaCommentQuote media={{ blockId: 'b', type: 'video', name: 'holiday-in-lisbon.mp4', caption: '', url: 'https://cdn.test/v.mp4' }} testId='q' />);

    expect(screen.getByText('holiday-in-lisbon.mp4').closest('.truncate')).toHaveAttribute('dir', 'auto');
  });

  it.each(['video', 'audio'] as const)('gives a %s icon the thumbnail\'s 24px place, so every card\'s name starts on one line', (type) => {
    render(<MediaCommentQuote media={{ blockId: 'b', type, name: 'clip', caption: '', url: 'https://cdn.test/m' }} testId='q' />);

    const lead = screen.getByTestId('q').firstElementChild!;
    expect(lead.className).toContain('h-6');
    expect(lead.className).toContain('w-6');
    expect(lead.querySelector('svg')).not.toBeNull();
  });

  it('names a block with neither name nor caption by its kind', () => {
    render(<MediaCommentQuote media={{ blockId: 'b', type: 'audio', name: '', caption: '', url: 'https://cdn.test/s.mp3' }} testId='q' />);

    expect(screen.getByTestId('q').textContent).toBe('Audio');
  });
});
